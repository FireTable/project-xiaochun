use std::sync::{
  atomic::{AtomicBool, AtomicU64, Ordering},
  Arc, Mutex,
};
use std::thread;
use std::time::Duration;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_window_state::StateFlags;

static MSG_COUNTER: AtomicU64 = AtomicU64::new(1);

fn generate_msg_id() -> String {
  let ms = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis())
    .unwrap_or(0);
  let seq = MSG_COUNTER.fetch_add(1, Ordering::SeqCst);
  format!("{}_{}", ms, seq)
}

fn resolve_file_path(path_str: &str) -> std::path::PathBuf {
  let p = path_str.trim();
  if p.starts_with("~/") || p == "~" {
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
      let rest = if p == "~" { "" } else { &p[2..] };
      return std::path::Path::new(&home).join(rest);
    }
  }
  std::path::PathBuf::from(p)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtocolMessage {
  pub id: Option<String>,
  pub action: String,
  pub payload: serde_json::Value,
  #[serde(rename = "rawUrl")]
  pub raw_url: Option<String>,
}

#[derive(Default)]
pub struct ProtocolState {
  pub pending_messages: Mutex<Vec<ProtocolMessage>>,
  /// Short-window dedupe of raw URLs (cold-start get_current retries / Opened + on_open_url).
  pub recent_raw_urls: Mutex<Vec<(String, u64)>>,
}

fn parse_deep_link_url(raw_url: &str) -> Option<ProtocolMessage> {
  let parsed = url::Url::parse(raw_url).ok()?;
  if parsed.scheme() != "xiaochun" {
    return None;
  }

  let host = parsed.host_str().unwrap_or("");
  let path = parsed.path().trim_start_matches('/');
  let action = if !host.is_empty() && host != "action" {
    host.to_string()
  } else if !path.is_empty() {
    path.to_string()
  } else {
    let mut act = String::new();
    for (k, v) in parsed.query_pairs() {
      if k == "action" {
        act = v.to_string();
        break;
      }
    }
    if act.is_empty() {
      "speak".to_string()
    } else {
      act
    }
  };

  let uses_action_param_for_route = host.is_empty() || host == "action";
  let mut payload_map = serde_json::Map::new();
  for (k, v) in parsed.query_pairs() {
    if !uses_action_param_for_route || k != "action" {
      payload_map.insert(k.to_string(), serde_json::Value::String(v.to_string()));
    }
  }

  // 如果包含 file 路径且没有有效的 text，在原生 Rust 端直接读取文件内容（绕过浏览器沙箱）
  if let Some(serde_json::Value::String(file_path_str)) = payload_map.get("file").cloned() {
    let has_empty_text = payload_map
      .get("text")
      .and_then(|v| v.as_str())
      .map(|s| s.trim().is_empty())
      .unwrap_or(true);

    if has_empty_text {
      let resolved = resolve_file_path(&file_path_str);
      match std::fs::read_to_string(&resolved) {
        Ok(content) => {
          log::info!("[Protocol] 成功从本地文件读取文本 (路径: {:?}, 字符数: {})", resolved, content.len());
          payload_map.insert("text".to_string(), serde_json::Value::String(content));
        }
        Err(err) => {
          log::error!("[Protocol] 读取文件失败 (路径: {:?}): {}", resolved, err);
          payload_map.insert(
            "fileError".to_string(),
            serde_json::Value::String(format!("无法读取文件 {:?}: {}", resolved, err)),
          );
        }
      }
    }
  }

  Some(ProtocolMessage {
    id: Some(generate_msg_id()),
    action,
    payload: serde_json::Value::Object(payload_map),
    raw_url: Some(raw_url.to_string()),
  })
}

fn protocol_trace(line: &str) {
  log::info!("{line}");
  if cfg!(debug_assertions) {
    let _ = std::fs::OpenOptions::new()
      .create(true)
      .append(true)
      .open("/tmp/xiaochun-protocol-trace.log")
      .and_then(|mut f| {
        use std::io::Write;
        let ms = std::time::SystemTime::now()
          .duration_since(std::time::UNIX_EPOCH)
          .map(|d| d.as_millis())
          .unwrap_or(0);
        writeln!(f, "{ms} {line}")
      });
  }
}

fn should_skip_duplicate_url(app: &AppHandle, url_str: &str) -> bool {
  let Some(state) = app.try_state::<Arc<ProtocolState>>() else {
    return false;
  };
  let Ok(mut recent) = state.recent_raw_urls.lock() else {
    return false;
  };
  let now = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0);
  recent.retain(|(_, t)| now.saturating_sub(*t) < 5000);
  if recent.iter().any(|(u, _)| u == url_str) {
    return true;
  }
  recent.push((url_str.to_string(), now));
  false
}

fn dispatch_protocol_url(app: &AppHandle, url_str: &str) {
  protocol_trace(&format!("[Protocol] 收到协议 URL: {url_str}"));
  if should_skip_duplicate_url(app, url_str) {
    protocol_trace(&format!("[Protocol] skip duplicate raw URL within 5s: {url_str}"));
    return;
  }
  if let Some(msg) = parse_deep_link_url(url_str) {
    if let Some(win) = app.get_webview_window("main") {
      let _ = win.unminimize();
      let _ = win.show();
      let _ = win.set_focus();
    }
    // 1. 存入待处理队列（解决冷启动时前端尚未初始化完成导致的事件丢失）
    if let Some(state) = app.try_state::<Arc<ProtocolState>>() {
      if let Ok(mut pending) = state.pending_messages.lock() {
        pending.push(msg.clone());
      }
    }
    // 2. 同时 emit 给可能已经就绪的前端监听器
    let _ = app.emit("protocol:action", msg);
  } else {
    protocol_trace(&format!("[Protocol] URL parse failed: {url_str}"));
  }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct InteractiveRect {
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

#[derive(Default, Clone)]
pub struct AlphaMaskData {
  pub width: u32,
  pub height: u32,
  pub win_width: f64,
  pub win_height: f64,
  pub mask: Vec<u8>,
}

#[derive(Default)]
pub struct PassthroughState {
  pub enabled: AtomicBool,
  pub interacting: AtomicBool,
  /// HTML overlay (menu / dialog) or pointer currently over DOM, not canvas.
  pub dom_blocks: AtomicBool,
  pub ui_rects: Mutex<Vec<InteractiveRect>>,
  pub alpha_mask: Mutex<Option<AlphaMaskData>>,
  pub ignoring: AtomicBool,
}

#[tauri::command]
fn set_passthrough_enabled(
  state: tauri::State<'_, Arc<PassthroughState>>,
  window: WebviewWindow,
  enabled: bool,
) -> Result<(), String> {
  state.enabled.store(enabled, Ordering::SeqCst);
  if !enabled {
    if state.ignoring.swap(false, Ordering::SeqCst) {
      let _ = window.set_ignore_cursor_events(false);
    }
  }
  Ok(())
}

#[tauri::command]
fn set_is_interacting(
  state: tauri::State<'_, Arc<PassthroughState>>,
  window: WebviewWindow,
  interacting: bool,
) -> Result<(), String> {
  state.interacting.store(interacting, Ordering::SeqCst);
  if interacting {
    if state.ignoring.swap(false, Ordering::SeqCst) {
      let _ = window.set_ignore_cursor_events(false);
    }
  }
  Ok(())
}

#[tauri::command]
fn set_dom_blocks_passthrough(
  state: tauri::State<'_, Arc<PassthroughState>>,
  window: WebviewWindow,
  blocks: bool,
) -> Result<(), String> {
  state.dom_blocks.store(blocks, Ordering::SeqCst);
  if blocks {
    if state.ignoring.swap(false, Ordering::SeqCst) {
      let _ = window.set_ignore_cursor_events(false);
    }
  }
  Ok(())
}

#[tauri::command]
fn update_interactive_rects(
  state: tauri::State<'_, Arc<PassthroughState>>,
  rects: Vec<InteractiveRect>,
) -> Result<(), String> {
  let mut lock = state.ui_rects.lock().map_err(|e| e.to_string())?;
  *lock = rects;
  Ok(())
}

#[tauri::command]
fn update_alpha_bitmask(
  state: tauri::State<'_, Arc<PassthroughState>>,
  width: u32,
  height: u32,
  window_width: f64,
  window_height: f64,
  mask: Vec<u8>,
) -> Result<(), String> {
  let mut lock = state.alpha_mask.lock().map_err(|e| e.to_string())?;
  *lock = Some(AlphaMaskData {
    width,
    height,
    win_width: window_width,
    win_height: window_height,
    mask,
  });
  Ok(())
}

#[tauri::command]
fn sync_runtime_state(
  app: tauri::AppHandle,
  state: serde_json::Value,
) -> Result<(), String> {
  let json_str = state.to_string();
  let _ = std::fs::write("/tmp/xiaochun-runtime-state.json", &json_str);
  let _ = std::fs::write(std::env::temp_dir().join("xiaochun-runtime-state.json"), &json_str);

  use tauri::Manager;
  if let Ok(app_data) = app.path().app_data_dir() {
    let _ = std::fs::create_dir_all(&app_data);
    let _ = std::fs::write(app_data.join("runtime-state.json"), &json_str);
  }
  Ok(())
}

#[tauri::command]
fn get_pending_protocol_actions(
  state: tauri::State<'_, Arc<ProtocolState>>,
) -> Result<Vec<ProtocolMessage>, String> {
  let mut lock = state.pending_messages.lock().map_err(|e| e.to_string())?;
  let messages = lock.drain(..).collect();
  Ok(messages)
}

/// 方案 A：松手/拖拽/拉伸结束时，将原生窗口位置与大小吸附限幅在当前显示器的可见工作区内（禁止出圈）
#[tauri::command]
fn clamp_window_to_monitor(window: WebviewWindow) -> Result<(), String> {
  let monitor = match window.current_monitor().map_err(|e| e.to_string())? {
    Some(m) => m,
    None => return Ok(()),
  };

  let win_pos = window.outer_position().map_err(|e| e.to_string())?;
  let win_size = window.outer_size().map_err(|e| e.to_string())?;

  let work_area = monitor.work_area();
  let (area_pos, area_size) = if work_area.size.width > 0 && work_area.size.height > 0 {
    (work_area.position, work_area.size)
  } else {
    (*monitor.position(), *monitor.size())
  };

  // 1. 宽、高不得超过屏幕可见工作区
  let new_width = win_size.width.min(area_size.width);
  let new_height = win_size.height.min(area_size.height);

  // 2. 窗口边框 [x, y, x + width, y + height] 严格限制在工作区之内
  let min_x = area_pos.x;
  let max_x = area_pos.x + (area_size.width as i32) - (new_width as i32);
  let min_y = area_pos.y;
  let max_y = area_pos.y + (area_size.height as i32) - (new_height as i32);

  let new_x = win_pos.x.clamp(min_x, max_x.max(min_x));
  let new_y = win_pos.y.clamp(min_y, max_y.max(min_y));

  if new_width != win_size.width || new_height != win_size.height {
    let _ = window.set_size(tauri::PhysicalSize::new(new_width, new_height));
  }
  if new_x != win_pos.x || new_y != win_pos.y {
    let _ = window.set_position(tauri::PhysicalPosition::new(new_x, new_y));
  }

  Ok(())
}

fn merge_loopback_no_proxy(existing: Option<&str>) -> String {
  const REQUIRED: [&str; 3] = ["localhost", "127.0.0.1", "::1"];
  let mut items: Vec<String> = existing
    .unwrap_or("")
    .split(',')
    .map(|s| s.trim())
    .filter(|s| !s.is_empty())
    .map(|s| s.to_string())
    .collect();

  for host in REQUIRED {
    if !items.iter().any(|item| item.eq_ignore_ascii_case(host)) {
      items.push(host.to_string());
    }
  }

  items.join(",")
}

fn resolve_existing_no_proxy<'a>(
  upper: Option<&'a str>,
  lower: Option<&'a str>,
) -> Option<&'a str> {
  upper
    .filter(|s| !s.trim().is_empty())
    .or_else(|| lower.filter(|s| !s.trim().is_empty()))
}

/// Ensure loopback addresses (localhost / 127.0.0.1 / ::1) always bypass system proxies
/// in Rust HTTP clients (e.g. reqwest / tauri-plugin-http). On Windows, `ProxyOverride`
/// often only contains `<local>`, which hyper-util does not translate to loopback hosts.
fn ensure_loopback_no_proxy() {
  let upper = std::env::var("NO_PROXY").ok();
  let lower = std::env::var("no_proxy").ok();
  let existing = resolve_existing_no_proxy(upper.as_deref(), lower.as_deref());
  let merged = merge_loopback_no_proxy(existing);
  std::env::set_var("NO_PROXY", &merged);
  if lower.is_some() {
    std::env::set_var("no_proxy", &merged);
  }
}

fn app_context<R: tauri::Runtime>() -> tauri::Context<R> {
  tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  ensure_loopback_no_proxy();

  let passthrough_state = Arc::new(PassthroughState::default());
  let monitor_state = Arc::clone(&passthrough_state);
  let protocol_state = Arc::new(ProtocolState::default());

  tauri::Builder::default()
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_http::init())
    .manage(passthrough_state)
    .manage(protocol_state)
    // ponytail: 持久化窗口尺寸 / 位置 — 启动时回放, resize/move 自动保存
    // 缩窄到只持久化 POSITION | SIZE, 不动 decorations/visible/fullscreen/maximized,
    // 避免和 tauri.conf.json 的硬配置 (decorations:false, transparent:true, alwaysOnTop:true)
    // 撞车, 也避免 startup restore 时窗口被瞬时 resize 打断 corner drag。
    .plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(StateFlags::POSITION | StateFlags::SIZE)
        .build()
    )
    .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
      for arg in args {
        if arg.starts_with("xiaochun://") {
          dispatch_protocol_url(app, &arg);
        }
      }
    }))
    .plugin(tauri_plugin_deep_link::init())
    .invoke_handler(tauri::generate_handler![
      set_passthrough_enabled,
      set_is_interacting,
      set_dom_blocks_passthrough,
      update_interactive_rects,
      update_alpha_bitmask,
      sync_runtime_state,
      get_pending_protocol_actions,
      clamp_window_to_monitor
    ])
    .setup(move |app| {
      #[cfg(desktop)]
      app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;

      // Install file logger before any protocol dispatch so cold-start lines are captured.
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
      {
        use tauri_plugin_deep_link::DeepLinkExt;
        let _ = app.deep_link().register_all();
        let app_handle = app.handle().clone();
        app.deep_link().on_open_url(move |event| {
          protocol_trace("[Protocol] on_open_url fired");
          for url in event.urls() {
            dispatch_protocol_url(&app_handle, url.as_str());
          }
        });

        // Cold start (esp. macOS): launch URL often is NOT in argv.
        // RunEvent::Opened may arrive slightly after setup, so poll get_current.
        let cold_handle = app.handle().clone();
        let drain_current = move |label: &str| {
          match cold_handle.deep_link().get_current() {
            Ok(Some(urls)) => {
              for url in urls {
                protocol_trace(&format!(
                  "[Protocol] cold-start URL recovered via get_current ({label}): {url}"
                ));
                dispatch_protocol_url(&cold_handle, url.as_str());
              }
              true
            }
            Ok(None) => {
              protocol_trace(&format!(
                "[Protocol] get_current ({label}): no cold-start deep link URLs"
              ));
              false
            }
            Err(err) => {
              protocol_trace(&format!("[Protocol] get_current ({label}) failed: {err}"));
              false
            }
          }
        };
        let _ = drain_current("setup-immediate");
        let poll_handle = app.handle().clone();
        thread::spawn(move || {
          for (i, delay_ms) in [100u64, 500, 1500].into_iter().enumerate() {
            thread::sleep(Duration::from_millis(delay_ms));
            match poll_handle.deep_link().get_current() {
              Ok(Some(urls)) if !urls.is_empty() => {
                for url in urls {
                  protocol_trace(&format!(
                    "[Protocol] cold-start URL recovered via get_current (poll#{i}): {url}"
                  ));
                  dispatch_protocol_url(&poll_handle, url.as_str());
                }
                break;
              }
              Ok(_) => {
                protocol_trace(&format!(
                  "[Protocol] get_current (poll#{i}): still empty"
                ));
              }
              Err(err) => {
                protocol_trace(&format!(
                  "[Protocol] get_current (poll#{i}) failed: {err}"
                ));
              }
            }
          }
        });
      }

      // 启动参数扫描（支持冷启动时直接传参 xiaochun:// 协议）
      let startup_handle = app.handle().clone();
      for arg in std::env::args() {
        if arg.starts_with("xiaochun://") {
          protocol_trace(&format!("[Protocol] argv deep link: {arg}"));
          dispatch_protocol_url(&startup_handle, &arg);
        }
      }

      #[cfg(target_os = "macos")]
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_shadow(false);
      }

      #[cfg(any(target_os = "macos", target_os = "windows"))]
      {
        // 方案 3：macOS / Windows 原生级 Canvas 像素透明度位图 (Alpha Bitmask) 高频判定线程 (16ms / ~60Hz)
        let app_handle: AppHandle = app.handle().clone();
        let state = monitor_state;

        thread::spawn(move || {
          loop {
            thread::sleep(Duration::from_millis(16));

            if !state.enabled.load(Ordering::SeqCst) {
              continue;
            }

            // 长按拖拽、或指针在 HTML（菜单/对话框/顶栏）上：整窗吃点击，不查 canvas 位图
            if state.interacting.load(Ordering::SeqCst) || state.dom_blocks.load(Ordering::SeqCst) {
              if state.ignoring.swap(false, Ordering::SeqCst) {
                if let Some(window) = app_handle.get_webview_window("main") {
                  let _ = window.set_ignore_cursor_events(false);
                }
              }
              continue;
            }

            let window = match app_handle.get_webview_window("main") {
              Some(w) => w,
              None => continue,
            };

            let cursor_pos = match app_handle.cursor_position() {
              Ok(pos) => pos,
              Err(_) => continue,
            };

            let win_pos = match window.outer_position() {
              Ok(pos) => pos,
              Err(_) => continue,
            };

            let scale = window.scale_factor().unwrap_or(1.0);
            let local_x = (cursor_pos.x - win_pos.x as f64) / scale;
            let local_y = (cursor_pos.y - win_pos.y as f64) / scale;

            let win_size = match window.inner_size() {
              Ok(size) => size.to_logical::<f64>(scale),
              Err(_) => continue,
            };

            // 鼠标超出窗口范围时，恢复为非穿透状态
            if local_x < 0.0 || local_y < 0.0 || local_x > win_size.width || local_y > win_size.height {
              if state.ignoring.swap(false, Ordering::SeqCst) {
                let _ = window.set_ignore_cursor_events(false);
              }
              continue;
            }

            // 1. 优先检查是否落在 UI 交互矩形（如顶栏操作区、右键菜单）
            let mut hit = false;
            if let Ok(rects) = state.ui_rects.lock() {
              for r in rects.iter() {
                if local_x >= r.x && local_x <= (r.x + r.width)
                  && local_y >= r.y && local_y <= (r.y + r.height) {
                  hit = true;
                  break;
                }
              }
            }

            // 2. 方案 3：查验 Canvas 真实像素 Alpha 透明度位图（1 纳秒位运算索引）
            if !hit {
              if let Ok(mask_lock) = state.alpha_mask.lock() {
                if let Some(mask_data) = mask_lock.as_ref() {
                  if mask_data.win_width > 0.0 && mask_data.win_height > 0.0 {
                    let norm_x = local_x / mask_data.win_width;
                    let norm_y = local_y / mask_data.win_height;
                    if norm_x >= 0.0 && norm_x < 1.0 && norm_y >= 0.0 && norm_y < 1.0 {
                      let mx = (norm_x * mask_data.width as f64) as usize;
                      let my = (norm_y * mask_data.height as f64) as usize;
                      let pixel_idx = my * mask_data.width as usize + mx;
                      let byte_idx = pixel_idx / 8;
                      let bit_idx = pixel_idx % 8;
                      if byte_idx < mask_data.mask.len() {
                        hit = (mask_data.mask[byte_idx] & (1 << bit_idx)) != 0;
                      }
                    }
                  }
                }
              }
            }

            if hit {
              // 落在有像素的角色实体上（服装/身体/发饰/鞋袜）或 UI 上，恢复窗口交互
              if state.ignoring.swap(false, Ordering::SeqCst) {
                let _ = window.set_ignore_cursor_events(false);
              }
            } else {
              // 落在透明像素（双腿缝隙、身体两侧空白），无缝穿透到底层桌面
              if !state.ignoring.swap(true, Ordering::SeqCst) {
                let _ = window.set_ignore_cursor_events(true);
              }
            }
          }
        });
      }

      Ok(())
    })
    .build(app_context())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      #[cfg(any(target_os = "macos", target_os = "ios"))]
      if let tauri::RunEvent::Opened { urls } = &event {
        protocol_trace(&format!(
          "[Protocol] RunEvent::Opened ({} url(s))",
          urls.len()
        ));
        for url in urls {
          dispatch_protocol_url(app_handle, url.as_str());
        }
      }
      let _ = (app_handle, &event);
    });
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{Read, Write};
  use std::net::TcpListener;

  #[test]
  fn merge_loopback_no_proxy_adds_required_hosts() {
    assert_eq!(merge_loopback_no_proxy(None), "localhost,127.0.0.1,::1");
    assert_eq!(merge_loopback_no_proxy(Some("")), "localhost,127.0.0.1,::1");
    assert_eq!(
      merge_loopback_no_proxy(Some("internal.corp, LOCALHOST")),
      "internal.corp,LOCALHOST,127.0.0.1,::1"
    );
    assert_eq!(
      merge_loopback_no_proxy(Some("localhost,127.0.0.1,::1")),
      "localhost,127.0.0.1,::1"
    );
    assert_eq!(
      resolve_existing_no_proxy(Some("  "), Some("internal.corp")),
      Some("internal.corp")
    );
    assert_eq!(
      resolve_existing_no_proxy(Some("upper.corp"), Some("lower.corp")),
      Some("upper.corp")
    );
  }

  #[test]
  fn default_capability_declares_http_scope_for_local_and_remote_providers() {
    let raw = include_str!("../capabilities/default.json");
    let cap: serde_json::Value = serde_json::from_str(raw).expect("valid capabilities/default.json");
    let perms = cap["permissions"].as_array().expect("permissions array");
    let http_perm = perms
      .iter()
      .find(|p| p.get("identifier").and_then(|v| v.as_str()) == Some("http:default"))
      .expect("http:default permission present");

    let urls: Vec<&str> = http_perm["allow"]
      .as_array()
      .expect("http:default allow array")
      .iter()
      .filter_map(|e| e.get("url").and_then(|u| u.as_str()))
      .collect();

    assert!(urls.contains(&"http://*:*"), "must allow http with arbitrary ports (e.g. :1234)");
    assert!(urls.contains(&"https://*:*"), "must allow https with arbitrary ports");
  }

  #[test]
  fn reqwest_bypasses_proxy_for_loopback_and_reads_no_cors_lmstudio_models() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let addr = listener.local_addr().unwrap();

    let body = r#"{"data":[{"id":"ornith-1.5-9b-mtp","object":"model","owned_by":"organization_owner"},{"id":"openai/gpt-oss-20b","object":"model","owned_by":"organization_owner"}],"object":"list"}"#;
    let body_owned = body.to_string();

    let server = thread::spawn(move || {
      if let Ok((mut stream, _)) = listener.accept() {
        let mut req_buf = [0u8; 2048];
        let _ = stream.read(&mut req_buf);
        // Deliberately omit Access-Control-Allow-Origin to reproduce LM Studio default settings
        let resp = format!(
          "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
          body_owned.len(),
          body_owned
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
      }
    });

    let result: serde_json::Value = tauri::async_runtime::block_on(async {
      // Configure an intentionally unreachable proxy + our merged NO_PROXY list
      // to verify loopback LM Studio traffic bypasses proxies.
      let proxy = tauri_plugin_http::reqwest::Proxy::all("http://127.0.0.1:1")
        .unwrap()
        .no_proxy(tauri_plugin_http::reqwest::NoProxy::from_string(
          &merge_loopback_no_proxy(None),
        ));
      let client = tauri_plugin_http::reqwest::Client::builder()
        .proxy(proxy)
        .build()
        .unwrap();
      let resp = client
        .get(format!("http://127.0.0.1:{}/v1/models", addr.port()))
        .send()
        .await
        .expect("loopback request should bypass proxy and succeed without CORS headers");
      assert_eq!(resp.status().as_u16(), 200);
      let text = resp.text().await.expect("read LM Studio body");
      serde_json::from_str(&text).expect("parse LM Studio JSON")
    });

    let _ = server.join();
    let models = result["data"].as_array().expect("data array");
    assert_eq!(models.len(), 2);
    assert_eq!(models[0]["id"], "ornith-1.5-9b-mtp");
  }

  fn invoke_http_fetch(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    origin_url: &str,
    target_url: &str,
    headers: Vec<(&str, &str)>,
  ) -> Result<u32, serde_json::Value> {
    let body = serde_json::json!({
      "clientConfig": {
        "method": "GET",
        "url": target_url,
        "headers": headers,
        "data": null,
        "maxRedirections": null,
        "connectTimeout": null,
        "proxy": null,
        "danger": null
      }
    });
    tauri::test::get_ipc_response(
      webview,
      tauri::webview::InvokeRequest {
        cmd: "plugin:http|fetch".into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: origin_url.parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.to_string(),
      },
    )
    .map(|b| b.deserialize::<u32>().unwrap())
  }

  #[test]
  fn live_tauri_http_plugin_ipc_scope_and_origin_probe() {
    ensure_loopback_no_proxy();
    let app = tauri::test::mock_builder()
      .plugin(tauri_plugin_http::init())
      .build(app_context())
      .expect("build mock tauri app with real capabilities/default.json");
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
      .build()
      .expect("create main webview");

    let origin_url = if cfg!(any(windows, target_os = "android")) {
      "http://tauri.localhost"
    } else {
      "tauri://localhost"
    };

    // 1. Test scope matching for all critical URLs (plugin:http|fetch validates scope synchronously before returning rid)
    let allowed_urls = [
      "http://localhost:1234/v1/models",
      "http://127.0.0.1:1234/v1/models",
      "http://[::1]:1234/v1/models",
      "http://localhost/v1/models",
      "https://api.openai.com/v1/models",
      "https://api.openai.com:443/v1/models",
      "https://api.siliconflow.cn/v1/audio/speech",
    ];
    for url in allowed_urls {
      let res = invoke_http_fetch(&webview, origin_url, url, vec![]);
      assert!(
        res.is_ok(),
        "URL should be allowed by capabilities/default.json: {url}, got err: {res:?}"
      );
    }

    // Non-http(s) scheme must be rejected
    let denied = invoke_http_fetch(&webview, origin_url, "file:///etc/passwd", vec![]);
    assert!(denied.is_err(), "file:// URL must be denied");

    // 2. Live end-to-end IPC round-trip (fetch -> fetch_send -> fetch_read_body) to a real local server
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let addr = listener.local_addr().unwrap();
    let captured_req = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let captured_req_clone = std::sync::Arc::clone(&captured_req);
    let body_owned = r#"{"data":[{"id":"ornith-1.5-9b-mtp","object":"model"}],"object":"list"}"#.to_string();

    let server = thread::spawn(move || {
      if let Ok((mut stream, _)) = listener.accept() {
        let mut req_buf = [0u8; 4096];
        let n = stream.read(&mut req_buf).unwrap_or(0);
        *captured_req_clone.lock().unwrap() = String::from_utf8_lossy(&req_buf[..n]).to_string();
        let resp = format!(
          "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
          body_owned.len(),
          body_owned
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
      }
    });

    let target = format!("http://127.0.0.1:{}/v1/models", addr.port());
    let rid = invoke_http_fetch(&webview, origin_url, &target, vec![("origin", "")])
      .expect("plugin:http|fetch should allow loopback custom port");

    let send_resp = tauri::test::get_ipc_response(
      &webview,
      tauri::webview::InvokeRequest {
        cmd: "plugin:http|fetch_send".into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: origin_url.parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "rid": rid })),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.to_string(),
      },
    )
    .expect("plugin:http|fetch_send should succeed")
    .deserialize::<serde_json::Value>()
    .unwrap();

    assert_eq!(send_resp["status"], 200);
    let response_rid = send_resp["rid"].as_u64().unwrap() as u32;

    let mut full_body = Vec::new();
    loop {
      let chunk_resp = tauri::test::get_ipc_response(
        &webview,
        tauri::webview::InvokeRequest {
          cmd: "plugin:http|fetch_read_body".into(),
          callback: tauri::ipc::CallbackFn(0),
          error: tauri::ipc::CallbackFn(1),
          url: origin_url.parse().unwrap(),
          body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "rid": response_rid })),
          headers: Default::default(),
          invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
      )
      .expect("plugin:http|fetch_read_body should succeed");
      let bytes = match chunk_resp {
        tauri::ipc::InvokeResponseBody::Raw(b) => b,
        tauri::ipc::InvokeResponseBody::Json(s) => panic!("unexpected json body: {s}"),
      };
      let last = *bytes.last().unwrap();
      if last == 1 {
        break;
      }
      full_body.extend_from_slice(&bytes[..bytes.len() - 1]);
    }

    let _ = server.join();
    let parsed: serde_json::Value = serde_json::from_slice(&full_body).expect("valid JSON");
    assert_eq!(parsed["data"][0]["id"], "ornith-1.5-9b-mtp");

    let raw_req = captured_req.lock().unwrap().to_lowercase();
    assert!(
      !raw_req.contains("\r\norigin:"),
      "Request must NOT send an Origin header (would trigger 403 on Ollama / strict local servers on Windows http://tauri.localhost). Captured request:\n{raw_req}"
    );
  }
}
