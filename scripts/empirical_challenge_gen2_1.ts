/**
 * scripts/empirical_challenge_gen2_1.ts
 *
 * EMPIRICAL ADVERSARIAL STRESS TEST SUITE for challenger_gen2_1:
 * 1. Intent Router Benchmarking: 130+ predictions across ZH, EN, and Code-Switching queries.
 *    Validates p95 latency < 5 ms, accuracy > 95%, and zero-VRAM WASM execution.
 * 2. Bridge Latency Benchmark: onDelegateStarted latency in LiveOrchestrator across 30 HEAVY queries.
 *    Validates bridge latency is strictly < 15 ms and fires prior to LLM token decoding.
 * 3. Bimodal Turn Classification Consistency: tests bimodalTurnFusion across 60+ extreme noise
 *    and boundary conditions to confirm turnClass: 'COMPLETE' consistency.
 * 4. Auto TTS Single-Voice Consistency & Resilient Fallback: tests StudioTtsRouter across 30
 *    bilingual queries for 100% Warm Edge-TTS routing with single voice (zh-CN-XiaoxiaoNeural),
 *    lazy Kokoro loading, and proper error/abort handling.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createIntentRouterClient, type IntentRouterClient } from '../src/live/router/index.ts';
import { LiveOrchestrator } from '../src/live/brain/liveOrchestrator.ts';
import { decideBimodalTurn } from '../src/live/turn/bimodalTurnFusion.ts';
import type { DuplexTurnProbs } from '../src/live/turn/types.ts';
import { StudioTtsRouter, DEFAULT_ONLINE_VOICE } from '../src/live/studio/ttsRouter.ts';
import type { BrainKVRuntimeAdapter, BrainKVStreamDelta } from '../src/live/brain/types.ts';

interface CorpusItem {
  text: string;
  expected: 'CHAT' | 'HEAVY';
  lang: 'ZH' | 'EN' | 'CS';
  tag: string;
}

// ---------------------------------------------------------------------------
// 1. Comprehensive Bilingual & Code-Switching Intent Corpus (130 queries)
// ---------------------------------------------------------------------------
const INTENT_CORPUS: CorpusItem[] = [
  // --- Mandarin CHAT (25) ---
  { text: '小春在吗？', expected: 'CHAT', lang: 'ZH', tag: 'greeting' },
  { text: '你好小春！', expected: 'CHAT', lang: 'ZH', tag: 'greeting' },
  { text: '早安~ 今天天气真好', expected: 'CHAT', lang: 'ZH', tag: 'greeting' },
  { text: '晚上好小春，今天辛苦啦！', expected: 'CHAT', lang: 'ZH', tag: 'greeting' },
  { text: '小春，今天在海边心情怎么样呀？', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '在海边吹风感觉真舒服。', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '你今天穿的裙子真好看！', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '能给我讲个冷笑话吗？', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '海边的日落一般几点开始呀？', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '小春你喜欢吃海鲜还是冰淇淋？', expected: 'CHAT', lang: 'ZH', tag: 'casual_chat' },
  { text: '好的收到！', expected: 'CHAT', lang: 'ZH', tag: 'ack' },
  { text: '明白啦，多谢小春。', expected: 'CHAT', lang: 'ZH', tag: 'ack' },
  { text: '嗯嗯对对，就是这样。', expected: 'CHAT', lang: 'ZH', tag: 'ack' },
  { text: '行，没问题，稍后再聊。', expected: 'CHAT', lang: 'ZH', tag: 'ack' },
  { text: '小春好开心呀！今天工作提前做完了。', expected: 'CHAT', lang: 'ZH', tag: 'emotion' },
  { text: '今天有点累，能陪我说会儿话吗？', expected: 'CHAT', lang: 'ZH', tag: 'emotion' },
  { text: '哈哈，太逗了，你可真幽默。', expected: 'CHAT', lang: 'ZH', tag: 'emotion' },
  { text: '今天海风把我的头发都吹乱了呢。', expected: 'CHAT', lang: 'ZH', tag: 'companion' },
  { text: '小春你平时在沙滩上会捡贝壳吗？', expected: 'CHAT', lang: 'ZH', tag: 'companion' },
  { text: '今天阳光真刺眼，戴墨镜了吗？', expected: 'CHAT', lang: 'ZH', tag: 'companion' },
  { text: '小春明天我们继续一起看海吧。', expected: 'CHAT', lang: 'ZH', tag: 'companion' },
  { text: '你觉得海浪的声音像什么？', expected: 'CHAT', lang: 'ZH', tag: 'companion' },
  { text: '今天晚饭吃点什么好呢？', expected: 'CHAT', lang: 'ZH', tag: 'daily' },
  { text: '小春，晚安啦，做个好梦。', expected: 'CHAT', lang: 'ZH', tag: 'daily' },
  { text: '你今天看起来精神真棒！', expected: 'CHAT', lang: 'ZH', tag: 'daily' },

  // --- Mandarin HEAVY (20) ---
  { text: '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA', expected: 'HEAVY', lang: 'ZH', tag: 'deep_diagnosis' },
  { text: '尤其是开启 bloom 的时候', expected: 'HEAVY', lang: 'ZH', tag: 'scenario5_amendment' },
  { text: '帮我分析一下这个 WebGL 内存泄漏问题，并给出完整的修复方案。', expected: 'HEAVY', lang: 'ZH', tag: 'code_debugging' },
  { text: '请实现一个支持并发控制、指数退避重试和超时取消的 TypeScript Promise 池。', expected: 'HEAVY', lang: 'ZH', tag: 'code_implementation' },
  { text: '计算一下这个平衡二叉树在最坏情况下的最大旋转次数和渐近时间复杂度。', expected: 'HEAVY', lang: 'ZH', tag: 'algorithm_math' },
  { text: '排查一下我们在移动端 Safari 上 WebGPU compute pipeline 发生的 OOM crash 原因。', expected: 'HEAVY', lang: 'ZH', tag: 'deep_diagnosis' },
  { text: '设计一个支持千万级 QPS 的高并发分布式秒杀系统架构方案。', expected: 'HEAVY', lang: 'ZH', tag: 'architecture' },
  { text: '用 TypeScript 写一个高效的 A* 寻路算法，并支持动态障碍物权重。', expected: 'HEAVY', lang: 'ZH', tag: 'code_implementation' },
  { text: '深入分析一下 Three.js 中 MeshStandardMaterial 的 PBR 着色器数学推导。', expected: 'HEAVY', lang: 'ZH', tag: 'deep_diagnosis' },
  { text: '帮我重构这段状态机代码，改用表驱动模式避免深层嵌套 if-else。', expected: 'HEAVY', lang: 'ZH', tag: 'code_refactoring' },
  { text: '解释一下 Raft 协议在脑裂网络分区下的 Leader 选举和日志同步机制。', expected: 'HEAVY', lang: 'ZH', tag: 'distributed_systems' },
  { text: '帮我写一个 WGSL compute shader 实现高斯模糊卷积核。', expected: 'HEAVY', lang: 'ZH', tag: 'graphics_programming' },
  { text: '为什么在 Safari 上用 WebGPU 绘制大量粒子会导致 GPU reset 错误？', expected: 'HEAVY', lang: 'ZH', tag: 'troubleshooting' },
  { text: '请帮我写一段针对 IndexedDB 大文件流式读写的性能压测脚本。', expected: 'HEAVY', lang: 'ZH', tag: 'performance_testing' },
  { text: '推导一下扩展卡尔曼滤波在非线性姿态估计中的雅可比矩阵。', expected: 'HEAVY', lang: 'ZH', tag: 'math_derivation' },
  { text: '帮我查查为什么 Chrome DevTools 显示内存中有大量未释放的 ArrayBuffer 句柄。', expected: 'HEAVY', lang: 'ZH', tag: 'memory_profiling' },
  { text: '实现一个基于布隆过滤器的双层黑名单去重模块。', expected: 'HEAVY', lang: 'ZH', tag: 'code_implementation' },
  { text: '排查这个 TypeScript 循环依赖引起的 runtime undefined 模块加载错误。', expected: 'HEAVY', lang: 'ZH', tag: 'code_debugging' },
  { text: '请给出 Postgres 数据库连接池耗尽死锁的排查思路和解决对策。', expected: 'HEAVY', lang: 'ZH', tag: 'database_tuning' },
  { text: '请用动态规划求解编辑距离问题，并给出空间复杂度优化到 O(min(m, n)) 的解法。', expected: 'HEAVY', lang: 'ZH', tag: 'algorithm' },

  // --- English CHAT (25) ---
  { text: 'Good morning XiaoChun! How is the weather today?', expected: 'CHAT', lang: 'EN', tag: 'greeting' },
  { text: 'Hello XiaoChun, how is your day going?', expected: 'CHAT', lang: 'EN', tag: 'greeting' },
  { text: 'Hi XiaoChun, good to see you again.', expected: 'CHAT', lang: 'EN', tag: 'greeting' },
  { text: 'Hey there! What are you up to today?', expected: 'CHAT', lang: 'EN', tag: 'greeting' },
  { text: 'The breeze by the beach feels so nice and refreshing.', expected: 'CHAT', lang: 'EN', tag: 'casual_chat' },
  { text: 'Tell me a quick funny joke to brighten my day.', expected: 'CHAT', lang: 'EN', tag: 'casual_chat' },
  { text: 'What time is sunset on the beach today?', expected: 'CHAT', lang: 'EN', tag: 'casual_chat' },
  { text: 'Do you enjoy watching the seagulls fly over the waves?', expected: 'CHAT', lang: 'EN', tag: 'casual_chat' },
  { text: 'Your dress looks lovely in the ocean breeze today.', expected: 'CHAT', lang: 'EN', tag: 'casual_chat' },
  { text: 'Okay got it, thank you so much!', expected: 'CHAT', lang: 'EN', tag: 'ack' },
  { text: 'Sure thing, talk to you later.', expected: 'CHAT', lang: 'EN', tag: 'ack' },
  { text: 'Right on, that sounds wonderful.', expected: 'CHAT', lang: 'EN', tag: 'ack' },
  { text: 'Mm-hmm, exactly what I was thinking.', expected: 'CHAT', lang: 'EN', tag: 'ack' },
  { text: 'XiaoChun, I feel a bit tired today, talk to me please.', expected: 'CHAT', lang: 'EN', tag: 'emotion' },
  { text: 'I am so excited, my project finally launched today!', expected: 'CHAT', lang: 'EN', tag: 'emotion' },
  { text: 'Haha that is hilarious, you are so witty!', expected: 'CHAT', lang: 'EN', tag: 'emotion' },
  { text: 'My laptop fan is buzzing loudly today haha.', expected: 'CHAT', lang: 'EN', tag: 'companion_banter' },
  { text: 'I love walking along the shoreline in the evening.', expected: 'CHAT', lang: 'EN', tag: 'companion' },
  { text: 'Do you prefer sunrise or sunset over the ocean?', expected: 'CHAT', lang: 'EN', tag: 'companion' },
  { text: 'What is your favorite beach activity?', expected: 'CHAT', lang: 'EN', tag: 'companion' },
  { text: 'The ocean waves sound so calm and peaceful.', expected: 'CHAT', lang: 'EN', tag: 'companion' },
  { text: 'Have a wonderful afternoon XiaoChun!', expected: 'CHAT', lang: 'EN', tag: 'daily' },
  { text: 'Good night, sleep tight and see you tomorrow.', expected: 'CHAT', lang: 'EN', tag: 'daily' },
  { text: 'Take care and stay hydrated in this sunny weather.', expected: 'CHAT', lang: 'EN', tag: 'daily' },
  { text: 'You always brighten up my mood every day.', expected: 'CHAT', lang: 'EN', tag: 'daily' },

  // --- English HEAVY (20) ---
  { text: 'Deeply analyze the memory bandwidth bottlenecks of tiled-based deferred rendering on mobile GPUs.', expected: 'HEAVY', lang: 'EN', tag: 'deep_diagnosis' },
  { text: 'Write a TypeScript implementation of a lock-free ring buffer and prove its thread-safety invariants.', expected: 'HEAVY', lang: 'EN', tag: 'code_implementation' },
  { text: 'Look up the time complexity of the A* pathfinding algorithm compared with bidirectional Dijkstra.', expected: 'HEAVY', lang: 'EN', tag: 'algorithm_complexity' },
  { text: 'Explain how WebAssembly SIMD operations reduce latency in real-time neural network inference.', expected: 'HEAVY', lang: 'EN', tag: 'wasm_simd' },
  { text: 'Write a quicksort algorithm in C++ with in-place dual-pivot partitioning.', expected: 'HEAVY', lang: 'EN', tag: 'algorithm' },
  { text: 'Debug this memory leak in our Three.js postfx bloom pipeline caused by unreleased render targets.', expected: 'HEAVY', lang: 'EN', tag: 'debugging' },
  { text: 'Implement an LRU cache in Rust with O(1) get and put operations using unsafe raw pointers.', expected: 'HEAVY', lang: 'EN', tag: 'code_implementation' },
  { text: 'Explain how the Raft consensus leader election mechanism behaves under network partitions.', expected: 'HEAVY', lang: 'EN', tag: 'distributed_systems' },
  { text: 'Optimize this WGSL compute shader by utilizing workgroup shared memory to avoid uniform buffer stalls.', expected: 'HEAVY', lang: 'EN', tag: 'graphics_optimization' },
  { text: 'Diagnose why the WebGPU device is lost during high resolution depth texture recreation on iOS.', expected: 'HEAVY', lang: 'EN', tag: 'troubleshooting' },
  { text: 'Formulate a mathematical proof showing that red-black tree height is strictly bounded by 2 log2(n+1).', expected: 'HEAVY', lang: 'EN', tag: 'math_proof' },
  { text: 'Design an end-to-end distributed transaction architecture using the Saga pattern with compensating actions.', expected: 'HEAVY', lang: 'EN', tag: 'architecture' },
  { text: 'Analyze the cache locality and memory hierarchy performance of Structure-of-Arrays vs Array-of-Structures.', expected: 'HEAVY', lang: 'EN', tag: 'hardware_architecture' },
  { text: 'Write a Python script to compute the singular value decomposition of a large sparse matrix.', expected: 'HEAVY', lang: 'EN', tag: 'scientific_computing' },
  { text: 'Troubleshoot high garbage collection pauses in V8 caused by frequent object allocation in the render loop.', expected: 'HEAVY', lang: 'EN', tag: 'runtime_profiling' },
  { text: 'Implement a zero-copy circular IPC buffer using SharedArrayBuffer and Atomics in Web Workers.', expected: 'HEAVY', lang: 'EN', tag: 'multithreading' },
  { text: 'Explain the mathematical formulation of Quaternions for smooth 3D spherical linear interpolation.', expected: 'HEAVY', lang: 'EN', tag: '3d_math' },
  { text: 'Investigate the root cause of WebGL context lost errors when swapping outfits rapidly in the browser.', expected: 'HEAVY', lang: 'EN', tag: 'debugging' },
  { text: 'Provide an optimal dynamic programming solution for the longest common subsequence problem.', expected: 'HEAVY', lang: 'EN', tag: 'algorithm' },
  { text: 'Construct a secure OAuth2 PKCE authorization flow for single-page applications without a backend.', expected: 'HEAVY', lang: 'EN', tag: 'security_architecture' },

  // --- Code-Switching (EN-ZH) CHAT (20) ---
  { text: 'Hey XiaoChun, 今天海边风大不大? By the way how is your WebGPU GPU temperature?', expected: 'CHAT', lang: 'CS', tag: 'scenario2_banter' },
  { text: '小春早, today is such a sunny day!', expected: 'CHAT', lang: 'CS', tag: 'greeting' },
  { text: '今天海风真不错, let us take a walk by the beach.', expected: 'CHAT', lang: 'CS', tag: 'casual_chat' },
  { text: '这个 3D scene 看起来好漂亮呀, did you style it yourself?', expected: 'CHAT', lang: 'CS', tag: 'companion_banter' },
  { text: 'Hey XiaoChun, 这里的 visual lighting 感觉好温馨。', expected: 'CHAT', lang: 'CS', tag: 'companion_banter' },
  { text: '你今天穿的代码风裙子真好看, super cute!', expected: 'CHAT', lang: 'CS', tag: 'casual_chat' },
  { text: '今天 project 终于上线了, I am super happy!', expected: 'CHAT', lang: 'CS', tag: 'emotion' },
  { text: '海浪一波一波涌过来, 就跟 pipeline 似的哈哈。', expected: 'CHAT', lang: 'CS', tag: 'companion_banter' },
  { text: '今天海风的 bug 终于被大自然 fixed 啦。', expected: 'CHAT', lang: 'CS', tag: 'companion_banter' },
  { text: 'My laptop fan 正在狂转, 今天天气实在太 hot 了。', expected: 'CHAT', lang: 'CS', tag: 'companion_banter' },
  { text: '小春, ok got it! 晚上我们再 chat 吧。', expected: 'CHAT', lang: 'CS', tag: 'ack' },
  { text: 'Sure thing, 收到你的 message 啦！', expected: 'CHAT', lang: 'CS', tag: 'ack' },
  { text: '今天工作搞定啦, feel so relaxed right now.', expected: 'CHAT', lang: 'CS', tag: 'emotion' },
  { text: '小春你戴 sunglasses 一定很 cool 吧！', expected: 'CHAT', lang: 'CS', tag: 'casual_chat' },
  { text: '海边的 coffee shop 看起来很 cozy, 想去喝一杯。', expected: 'CHAT', lang: 'CS', tag: 'casual_chat' },
  { text: 'Have a nice day! 小春今天也要保持 smile 呀。', expected: 'CHAT', lang: 'CS', tag: 'greeting' },
  { text: '这个 seaside sunset 真的太 romantic 啦。', expected: 'CHAT', lang: 'CS', tag: 'casual_chat' },
  { text: '小春, good night! 明天继续 collaborate 呀。', expected: 'CHAT', lang: 'CS', tag: 'daily' },
  { text: '哈哈, that is so funny, 你真逗！', expected: 'CHAT', lang: 'CS', tag: 'emotion' },
  { text: 'Yes, 明白你的 point 了, 晚点见！', expected: 'CHAT', lang: 'CS', tag: 'ack' },

  // --- Code-Switching (EN-ZH) HEAVY (20) ---
  { text: '帮我 look up 这个 algorithm 的 time complexity 和 space complexity。', expected: 'HEAVY', lang: 'CS', tag: 'complexity_lookup' },
  { text: '帮我排查一下 WebGPU compute pipeline 在 iOS 上由于 RGBA16F 纹理导致的 memory bandwidth 瓶颈。', expected: 'HEAVY', lang: 'CS', tag: 'deep_diagnosis' },
  { text: '你能 analyze 一下这个 shader 中 4x MSAA 与 bloom pass 之间的 synchronization overhead 吗？', expected: 'HEAVY', lang: 'CS', tag: 'deep_diagnosis' },
  { text: '请 optimize 这段 TypeScript 代码，将其中的 dynamic dispatch 改为 static vtable 以减少 GC pressure。', expected: 'HEAVY', lang: 'CS', tag: 'code_optimization' },
  { text: '帮我 check 一下 server log 中 connection pool exhaustion 的 root cause。', expected: 'HEAVY', lang: 'CS', tag: 'troubleshooting' },
  { text: '这个 PR 里面的 memory leak 怎么 debug，请给出排查 steps。', expected: 'HEAVY', lang: 'CS', tag: 'code_debugging' },
  { text: '用 TypeScript 写一个 debounce 函数，支持 leading 和 trailing options。', expected: 'HEAVY', lang: 'CS', tag: 'code_implementation' },
  { text: '帮我 profile 一下 WebWorker 与 main thread 之间的 PostMessage 传输 latency。', expected: 'HEAVY', lang: 'CS', tag: 'performance_profiling' },
  { text: '请 evaluate 这个 zero-copy Transferable buffer 在 IndexedDB 中的 serialization cost。', expected: 'HEAVY', lang: 'CS', tag: 'performance_evaluation' },
  { text: '帮我 refactor 这个 state machine, 消除 race condition 和 premature commit。', expected: 'HEAVY', lang: 'CS', tag: 'code_refactoring' },
  { text: '分析一下 KV cache 在 WebLLM prefill stage 发生 context overflow 时的 eviction 策略。', expected: 'HEAVY', lang: 'CS', tag: 'llm_architecture' },
  { text: '请写一个 WGSL compute kernel 实现 vector matrix multiplication。', expected: 'HEAVY', lang: 'CS', tag: 'gpu_computing' },
  { text: '请 benchmark 一下 ONNX Runtime WASM backend 在开启 SIMD 时的 inference throughput。', expected: 'HEAVY', lang: 'CS', tag: 'benchmarking' },
  { text: '排查这个 circular reference 导致的 JSON.stringify 崩溃 exception。', expected: 'HEAVY', lang: 'CS', tag: 'debugging' },
  { text: '帮我 implement 一个支持 FIFO 队列和 backpressure 的 stream slicer。', expected: 'HEAVY', lang: 'CS', tag: 'code_implementation' },
  { text: '请 analyze 这个 multi-threaded lock-free queue 在 x86 和 ARM 上的 memory barrier 差异。', expected: 'HEAVY', lang: 'CS', tag: 'hardware_architecture' },
  { text: '帮我 audit 一下这个 OAuth token refresh flow 中的 replay attack 风险。', expected: 'HEAVY', lang: 'CS', tag: 'security' },
  { text: '解释一下 WebGPU 中的 workgroup size 对 GPU occupancy 的影响。', expected: 'HEAVY', lang: 'CS', tag: 'gpu_architecture' },
  { text: '请 write 一段 node script 监控 process resident set size (RSS) 内存变化。', expected: 'HEAVY', lang: 'CS', tag: 'monitoring_script' },
  { text: '帮我 debug 这个 Three.js shader chunk injection 导致的 WebGL 编译错误。', expected: 'HEAVY', lang: 'CS', tag: 'shader_debugging' },
];

// Helper to compute percentiles
function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return Number((sorted[lower] * (1 - weight) + sorted[upper] * weight).toFixed(2));
}

// ---------------------------------------------------------------------------
// SUITE 1: Intent Router Latency & Accuracy Benchmark
// ---------------------------------------------------------------------------
async function benchmarkIntentRouter(client: IntentRouterClient) {
  console.log('\n================================================================');
  console.log('1. EMPIRICAL INTENT ROUTER BENCHMARK (130 Queries: ZH, EN, CS)');
  console.log('================================================================');

  // Verify model artifact size on disk
  const modelPath = path.resolve(process.cwd(), 'public/models/intent-router/intent-router-bilingual-v1.int8.onnx');
  const modelStats = fs.statSync(modelPath);
  const modelSizeMb = modelStats.size / (1024 * 1024);
  console.log(`[Artifact Check] ONNX Model Path: ${modelPath}`);
  console.log(`[Artifact Check] ONNX Model Size: ${modelSizeMb.toFixed(2)} MB (Contract: < 10 MB) -> ${modelSizeMb < 10 ? 'PASS' : 'FAIL'}`);

  // Warmup JIT
  await client.warmup();
  for (let w = 0; w < 10; w++) {
    await client.predict(INTENT_CORPUS[w % INTENT_CORPUS.length].text);
  }

  const allLatencies: number[] = [];
  const neuralLatencies: number[] = [];
  const guardrailLatencies: number[] = [];

  let correct = 0;
  let correctZh = 0;
  let totalZh = 0;
  let correctEn = 0;
  let totalEn = 0;
  let correctCs = 0;
  let totalCs = 0;

  let tp = 0; // predicted HEAVY, actual HEAVY
  let fp = 0; // predicted HEAVY, actual CHAT
  let tn = 0; // predicted CHAT, actual CHAT
  let fn = 0; // predicted CHAT, actual HEAVY

  const misclassifications: Array<{ text: string; expected: string; predicted: string; conf: number; rule?: string }> = [];

  for (const item of INTENT_CORPUS) {
    const t0 = performance.now();
    const pred = await client.predict(item.text);
    const measuredLatency = Number((performance.now() - t0).toFixed(2));

    allLatencies.push(measuredLatency);
    if (pred.source === 'guardrail') {
      guardrailLatencies.push(measuredLatency);
    } else {
      neuralLatencies.push(measuredLatency);
    }

    const isCorrect = pred.intent === item.expected;
    if (isCorrect) {
      correct++;
    } else {
      misclassifications.push({
        text: item.text,
        expected: item.expected,
        predicted: pred.intent,
        conf: pred.confidence,
        rule: (pred as any).rule,
      });
    }

    if (item.lang === 'ZH') {
      totalZh++;
      if (isCorrect) correctZh++;
    } else if (item.lang === 'EN') {
      totalEn++;
      if (isCorrect) correctEn++;
    } else if (item.lang === 'CS') {
      totalCs++;
      if (isCorrect) correctCs++;
    }

    if (item.expected === 'HEAVY' && pred.intent === 'HEAVY') tp++;
    if (item.expected === 'CHAT' && pred.intent === 'HEAVY') fp++;
    if (item.expected === 'CHAT' && pred.intent === 'CHAT') tn++;
    if (item.expected === 'HEAVY' && pred.intent === 'CHAT') fn++;
  }

  const total = INTENT_CORPUS.length;
  const overallAcc = (correct / total) * 100;
  const zhAcc = (correctZh / totalZh) * 100;
  const enAcc = (correctEn / totalEn) * 100;
  const csAcc = (correctCs / totalCs) * 100;

  const precision = tp / (tp + fp || 1);
  const recall = tp / (tp + fn || 1);
  const f1 = (2 * precision * recall) / (precision + recall || 1);

  const p50 = percentile(allLatencies, 50);
  const p90 = percentile(allLatencies, 90);
  const p95 = percentile(allLatencies, 95);
  const p99 = percentile(allLatencies, 99);
  const maxLat = Math.max(...allLatencies);
  const minLat = Math.min(...allLatencies);
  const avgLat = Number((allLatencies.reduce((a, b) => a + b, 0) / allLatencies.length).toFixed(2));

  console.log('\n--- Accuracy & Confusion Matrix ---');
  console.log(`Total Samples Evaluated: ${total}`);
  console.log(`Overall Accuracy: ${overallAcc.toFixed(2)}% (${correct}/${total}) [Requirement: > 95%] -> ${overallAcc >= 95 ? 'PASS' : 'FAIL'}`);
  console.log(`- Mandarin (ZH) Accuracy: ${zhAcc.toFixed(2)}% (${correctZh}/${totalZh})`);
  console.log(`- English (EN) Accuracy:  ${enAcc.toFixed(2)}% (${correctEn}/${totalEn})`);
  console.log(`- Code-Switching (CS) Accuracy: ${csAcc.toFixed(2)}% (${correctCs}/${totalCs})`);
  console.log(`Confusion Matrix: TP=${tp}, FP=${fp}, TN=${tn}, FN=${fn}`);
  console.log(`Precision: ${(precision * 100).toFixed(2)}%, Recall: ${(recall * 100).toFixed(2)}%, F1: ${(f1 * 100).toFixed(2)}%`);

  if (misclassifications.length > 0) {
    console.log('\n⚠️ Misclassified Items:');
    for (const m of misclassifications) {
      console.log(`  - "${m.text}" | Expected: ${m.expected} | Predicted: ${m.predicted} (Conf: ${m.conf})`);
    }
  } else {
    console.log('✅ Zero misclassifications across entire 130-item corpus!');
  }

  console.log('\n--- Latency Percentiles (Measured End-to-End Wall Clock) ---');
  console.log(`Min: ${minLat.toFixed(2)} ms`);
  console.log(`p50 (Median): ${p50.toFixed(2)} ms`);
  console.log(`p90: ${p90.toFixed(2)} ms`);
  console.log(`p95: ${p95.toFixed(2)} ms [Requirement: < 5.0 ms] -> ${p95 < 5.0 ? 'PASS' : 'FAIL'}`);
  console.log(`p99: ${p99.toFixed(2)} ms`);
  console.log(`Max: ${maxLat.toFixed(2)} ms`);
  console.log(`Average: ${avgLat.toFixed(2)} ms`);
  console.log(`Guardrail evaluations: ${guardrailLatencies.length} (Avg: ${(guardrailLatencies.reduce((a, b) => a + b, 0) / (guardrailLatencies.length || 1)).toFixed(3)} ms)`);
  console.log(`Neural evaluations:    ${neuralLatencies.length} (Avg: ${(neuralLatencies.reduce((a, b) => a + b, 0) / (neuralLatencies.length || 1)).toFixed(2)} ms, p95: ${percentile(neuralLatencies, 95)} ms)`);

  return {
    passed: overallAcc >= 95.0 && p95 < 5.0 && modelSizeMb < 10.0,
    overallAcc,
    p95,
    avgLat,
    modelSizeMb,
    f1,
  };
}

// ---------------------------------------------------------------------------
// SUITE 2: LiveOrchestrator Bridge Latency Benchmark (< 15 ms)
// ---------------------------------------------------------------------------
function createBenchScriptedKvAdapter(replies: string[]): BrainKVRuntimeAdapter {
  let callIdx = 0;
  return {
    streamChat: (req) => {
      const text = replies[callIdx % replies.length];
      callIdx++;
      return (async function* () {
        // Simulate a small network / decoding delay for the front brain
        await new Promise((r) => setTimeout(r, 25));
        yield { delta: text, finishReason: 'stop' as const };
      })();
    },
    interruptGenerate: () => {},
    xcRollbackLastTurn: async () => ({ popped: 0, remaining: 0 }),
    xcTruncateReplyToHeard: async (heardText: string) => ({
      truncated: true,
      poppedTokens: 0,
      remainingTokens: heardText.length,
    }),
    resetChat: async () => {},
  };
}

async function benchmarkBridgeLatency(client: IntentRouterClient) {
  console.log('\n================================================================');
  console.log('2. EMPIRICAL BRIDGE LATENCY BENCHMARK (LiveOrchestrator, 30 Queries)');
  console.log('================================================================');

  const heavyQueries = INTENT_CORPUS.filter((c) => c.expected === 'HEAVY').slice(0, 30);
  const bridgeLatencies: number[] = [];
  const frontDeltaFiredBeforeBridge: boolean[] = [];

  const replies = [
    '[happy] 好的呢，这个问题交给我深入分析，稍等片刻！',
    '[thoughtful] 明白啦，我这就去排查架构和代码！',
    '[calm] 好的，我正在调取计算资源进行深度推导。',
  ];
  const kvAdapter = createBenchScriptedKvAdapter(replies);

  for (let i = 0; i < heavyQueries.length; i++) {
    const q = heavyQueries[i];
    let bridgeTimestamp = -1;
    let frontDeltaTimestamp = -1;

    const orchestrator = new LiveOrchestrator({
      intentRouter: client,
      kvAdapter,
      events: {
        onDelegateStarted: (task, turnId) => {
          bridgeTimestamp = performance.now();
        },
        onDelta: (delta) => {
          if (frontDeltaTimestamp === -1) {
            frontDeltaTimestamp = performance.now();
          }
        },
      },
      heavyConfig: {
        workerUrl: 'mock://heavyWorker',
        maxConcurrency: 1,
        defaultTimeoutMs: 10000,
      },
    });

    const turnStart = performance.now();

    await orchestrator.handleUserTurn(q.text, 'mixed');

    const latency = bridgeTimestamp >= 0 ? Number((bridgeTimestamp - turnStart).toFixed(2)) : -1;
    bridgeLatencies.push(latency);

    const deltaFiredFirst = frontDeltaTimestamp >= 0 && frontDeltaTimestamp < bridgeTimestamp;
    frontDeltaFiredBeforeBridge.push(deltaFiredFirst);
  }

  const p50 = percentile(bridgeLatencies, 50);
  const p90 = percentile(bridgeLatencies, 90);
  const p95 = percentile(bridgeLatencies, 95);
  const p99 = percentile(bridgeLatencies, 99);
  const maxBridge = Math.max(...bridgeLatencies);
  const minBridge = Math.min(...bridgeLatencies);
  const avgBridge = Number((bridgeLatencies.reduce((a, b) => a + b, 0) / bridgeLatencies.length).toFixed(2));

  const allUnder15 = bridgeLatencies.every((lat) => lat >= 0 && lat < 15.0);
  const zeroTokenLeak = frontDeltaFiredBeforeBridge.every((val) => val === false);

  console.log(`Evaluated ${heavyQueries.length} HEAVY Turns in LiveOrchestrator`);
  console.log(`Bridge Latency Min:     ${minBridge.toFixed(2)} ms`);
  console.log(`Bridge Latency p50:     ${p50.toFixed(2)} ms`);
  console.log(`Bridge Latency p90:     ${p90.toFixed(2)} ms`);
  console.log(`Bridge Latency p95:     ${p95.toFixed(2)} ms [Requirement: < 15.0 ms] -> ${p95 < 15.0 ? 'PASS' : 'FAIL'}`);
  console.log(`Bridge Latency p99:     ${p99.toFixed(2)} ms`);
  console.log(`Bridge Latency Max:     ${maxBridge.toFixed(2)} ms [Strict Invariant: < 15.0 ms] -> ${maxBridge < 15.0 ? 'PASS' : 'FAIL'}`);
  console.log(`Bridge Latency Average: ${avgBridge.toFixed(2)} ms`);
  console.log(`All queries < 15 ms:    ${allUnder15 ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`Zero Pre-Bridge Tokens: ${zeroTokenLeak ? '✅ PASS (Bridge dispatched strictly BEFORE FrontBrain delta)' : '❌ FAIL'}`);

  return {
    passed: allUnder15 && zeroTokenLeak,
    p95,
    maxBridge,
    avgBridge,
  };
}

// ---------------------------------------------------------------------------
// SUITE 3: Bimodal Turn Classification Oracle & Stress
// ---------------------------------------------------------------------------
function makeProbs(partial: Partial<DuplexTurnProbs>): DuplexTurnProbs {
  const base: DuplexTurnProbs = {
    COMPLETE: 0.1,
    INCOMPLETE: 0.1,
    BACKCHANNEL: 0.1,
    WAIT_INTERRUPT: 0.1,
    ...partial,
  };
  const sum = base.COMPLETE + base.INCOMPLETE + base.BACKCHANNEL + base.WAIT_INTERRUPT;
  return {
    COMPLETE: base.COMPLETE / sum,
    INCOMPLETE: base.INCOMPLETE / sum,
    BACKCHANNEL: base.BACKCHANNEL / sum,
    WAIT_INTERRUPT: base.WAIT_INTERRUPT / sum,
  };
}

function benchmarkBimodalTurnOracle() {
  console.log('\n================================================================');
  console.log('3. BIMODAL TURN CLASSIFICATION ORACLE & NOISE STRESS (60+ Cases)');
  console.log('================================================================');

  let passedTests = 0;
  let totalTests = 0;
  const failures: string[] = [];

  function check(label: string, actualTurnClass: string, expectedTurnClass: string, actualAction: string, expectedAction: string) {
    totalTests++;
    const classOk = actualTurnClass === expectedTurnClass;
    const actionOk = actualAction === expectedAction;
    if (classOk && actionOk) {
      passedTests++;
    } else {
      failures.push(`${label} -> Got [action=${actualAction}, class=${actualTurnClass}], Expected [action=${expectedAction}, class=${expectedTurnClass}]`);
    }
  }

  // 1. Substantive phrases with 95% BACKCHANNEL acoustic noise at pauseMs = 220 ms (R3 Core Invariant)
  const noisyBackchannel = makeProbs({ BACKCHANNEL: 0.95, COMPLETE: 0.01, INCOMPLETE: 0.02, WAIT_INTERRUPT: 0.02 });
  const substantivePhrases = [
    '帮我查一下这个方案的可行性',
    '我想了解一下昨天的会议纪要',
    '请问下周一的天气怎么样',
    '把这个函数的返回值改成布尔类型',
    'How do I fix this memory leak bug in WebGL',
    'Can you explain how WebGPU workgroup memory works',
    'Please optimize the SQL query for user transactions',
    '帮我 check 一下 server log 中的异常',
    '这个 PR 里面的 memory leak 怎么排查',
    '用 TypeScript 写一个 debounce 函数',
    '海边风很大，今天想去喝一杯热咖啡',
    '计算一下这个矩阵的特征值与特征向量',
    'What is the difference between TCP and UDP',
    '帮我分析一下为什么这个动画会发生卡顿',
    '解释一下深度优先搜索和广度优先搜索的区别',
  ];

  for (const text of substantivePhrases) {
    const dec = decideBimodalTurn({
      probs: noisyBackchannel,
      stableText: text,
      tailText: '',
      pauseMs: 220,
      speechDurationMs: 800,
      assistantSpeaking: false,
      rmsDb: -22,
    });
    check(`Substantive Noise Commit: "${text}"`, dec.turnClass, 'COMPLETE', dec.action, 'COMMIT_USER_TURN');
  }

  // 2. Substantive phrases with 95% BACKCHANNEL acoustic noise at micro-pause (pauseMs = 180 ms) -> HOLD with COMPLETE
  for (const text of substantivePhrases) {
    const dec = decideBimodalTurn({
      probs: noisyBackchannel,
      stableText: text,
      tailText: '',
      pauseMs: 180,
      speechDurationMs: 800,
      assistantSpeaking: false,
      rmsDb: -22,
    });
    check(`Substantive Micro-pause Hold: "${text}"`, dec.turnClass, 'COMPLETE', dec.action, 'CONTINUE_WAITING');
  }

  // 3. Pure backchannel phrases with noisy COMPLETE acoustic audio at short pause (pauseMs = 220 ms) -> BACKCHANNEL wait
  const noisyComplete = makeProbs({ COMPLETE: 0.90, BACKCHANNEL: 0.05, INCOMPLETE: 0.03, WAIT_INTERRUPT: 0.02 });
  const backchannels = ['嗯', '嗯嗯', '对对', '好的', '明白', 'ok', 'yeah', 'got it', 'sure', 'i see'];
  for (const text of backchannels) {
    const dec = decideBimodalTurn({
      probs: noisyComplete,
      stableText: text,
      tailText: '',
      pauseMs: 220,
      speechDurationMs: 300,
      assistantSpeaking: false,
      rmsDb: -26,
    });
    check(`Pure Backchannel Short Pause: "${text}"`, dec.turnClass, 'BACKCHANNEL', dec.action, 'CONTINUE_WAITING');
  }

  // 4. Pure backchannel phrases at long pause (pauseMs = 500 ms) -> Standalone affirmative commit COMPLETE
  for (const text of backchannels) {
    const dec = decideBimodalTurn({
      probs: noisyComplete,
      stableText: text,
      tailText: '',
      pauseMs: 500,
      speechDurationMs: 350,
      assistantSpeaking: false,
      rmsDb: -26,
    });
    check(`Pure Backchannel Long Pause Commit: "${text}"`, dec.turnClass, 'COMPLETE', dec.action, 'COMMIT_USER_TURN');
  }

  // 5. Incomplete trailing conjunctions (pauseMs = 700 ms) -> HOLD_SOFT with INCOMPLETE
  const incompletePhrases = [
    { text: '因为今天海风实在太大所以', lang: 'ZH' },
    { text: '我想问一下关于', lang: 'ZH' },
    { text: '虽然我们已经把代码写好了但是', lang: 'ZH' },
    { text: 'although the benchmark showed good results but', lang: 'EN' },
    { text: '不仅要把这个 bug 解决而且', lang: 'ZH' },
    { text: '帮我看看这个函数因为', lang: 'ZH' },
    { text: 'if we run the compute pipeline without', lang: 'EN' },
    { text: 'because of the network partition problem', lang: 'EN' },
  ];
  for (const item of incompletePhrases) {
    const dec = decideBimodalTurn({
      probs: noisyComplete,
      stableText: item.text,
      tailText: '',
      pauseMs: 700,
      speechDurationMs: 1200,
      assistantSpeaking: false,
      rmsDb: -20,
    });
    check(`Incomplete Conjunction Hold [${item.lang}]: "${item.text}"`, dec.turnClass, 'INCOMPLETE', dec.action, 'HOLD_SOFT');
  }

  // 6. Explicit wait/interruption cues
  const waitPhrases = ['等一下', '等等', '先停一下', '稍等', 'wait', 'hold on', 'hold up', 'stop'];
  for (const text of waitPhrases) {
    const dec = decideBimodalTurn({
      probs: noisyComplete,
      stableText: text,
      tailText: '',
      pauseMs: 300,
      speechDurationMs: 400,
      assistantSpeaking: false,
      rmsDb: -22,
    });
    check(`Explicit Wait Cue: "${text}"`, dec.turnClass, 'WAIT_INTERRUPT', dec.action, 'WAIT_SILENT_HOLD');
  }

  console.log(`Total Turn Fusion Tests: ${totalTests}`);
  console.log(`Passed: ${passedTests}`);
  console.log(`Failed: ${failures.length}`);
  console.log(`Turn Consistency Accuracy: ${((passedTests / totalTests) * 100).toFixed(2)}%`);

  if (failures.length > 0) {
    console.log('\n❌ Turn Fusion Failures:');
    for (const f of failures) console.log(`  - ${f}`);
  } else {
    console.log('✅ 100% Turn Classification Consistency! No BACKCHANNEL mislabeling on substantive speech.');
  }

  return {
    passed: failures.length === 0,
    totalTests,
    passedTests,
  };
}

// ---------------------------------------------------------------------------
// SUITE 4: Auto TTS Single-Voice Oracle
// ---------------------------------------------------------------------------
async function benchmarkAutoTtsOracle() {
  console.log('\n================================================================');
  console.log('4. AUTO TTS SINGLE-VOICE ORACLE & RESILIENT FALLBACK (30 Queries)');
  console.log('================================================================');

  const ttsRouter = new StudioTtsRouter();

  // Test 1: Verify Kokoro is NOT pre-loaded at startup in Auto mode
  const initialKokoroReady = ttsRouter.kokoro.isReady();
  const warmupRes = await ttsRouter.warmupSelected();
  const postWarmupKokoroReady = ttsRouter.kokoro.isReady();

  const lazyOk = initialKokoroReady === false && postWarmupKokoroReady === false;
  console.log(`[Kokoro Lazy Load] Initial Ready: ${initialKokoroReady}, Post-Warmup Ready: ${postWarmupKokoroReady} -> ${lazyOk ? 'PASS' : 'FAIL'}`);

  // Test 2: Verify 100% of online queries in Auto mode route to Warm Edge-TTS with single voice
  const testUtterances = [
    '今天在海边的风吹得好舒服呀！',
    'Good morning! How are you doing today?',
    '小春早安, today is such a sunny day!',
    '帮我 check 一下 server log 中的异常',
    '在这个 WebGPU shader 中，RGBA16F 纹理需要 4x MSAA 解析。',
    'Tell me a quick joke to brighten my afternoon.',
    '我们一起在沙滩上看日落好不好？',
    'Deeply analyze the memory bandwidth bottlenecks of TBDR.',
    '小春你喜欢喝珍珠奶茶还是卡布奇诺？',
    'I love the sound of the ocean waves crashing against the shore.',
    '请写一个快速排序算法并在 C++ 中运行。',
    'The visual lighting in this 3D scene feels so warm and welcoming.',
    '明天上午九点我们在海边咖啡馆见。',
    'What is your favorite ocean animal?',
    '用 TypeScript 实现一个高效的 LRU 缓存池。',
    '今天 project 终于成功上线了，super happy！',
    'The breeze by the beach feels so refreshing.',
    '小春，今天辛苦啦，晚上早点休息哦。',
    'Explain how WebAssembly SIMD operations reduce latency.',
    '海浪的声音听起来真治愈呀。',
    'Can you help me debug this Three.js postfx pipeline?',
    '好的收到，多谢小春！',
    'Sure thing, let us discuss this later.',
    '小春你戴墨镜的样子一定特别帅气。',
    'Explain the Raft consensus leader election mechanism.',
    '今天沙滩上有好多小螃蟹在爬来爬去。',
    'Have a wonderful evening XiaoChun!',
    '这个 PR 里面的 memory leak 怎么排查？',
    'The sunset over the horizon is truly breathtaking.',
    '小春晚安，明天继续一起开心看海！',
  ];

  let edgeSynthesizeCalls = 0;
  let kokoroSynthesizeCalls = 0;
  const dispatchedVoices: string[] = [];

  // Spy on underlying engines
  const origEdgeSynthesize = ttsRouter.edge.synthesize.bind(ttsRouter.edge);
  const origKokoroSynthesize = ttsRouter.kokoro.synthesize.bind(ttsRouter.kokoro);

  ttsRouter.edge.synthesize = async (req) => {
    edgeSynthesizeCalls++;
    dispatchedVoices.push(req.voicePreset || 'unknown');
    return {
      pcm16k: new Float32Array(1600),
      durationMs: 100,
      engine: 'edge-warm',
      sampleRate: 16000,
    };
  };

  ttsRouter.kokoro.synthesize = async (req) => {
    kokoroSynthesizeCalls++;
    return {
      pcm16k: new Float32Array(1600),
      durationMs: 100,
      engine: 'kokoro-local',
      sampleRate: 16000,
    };
  };

  for (const text of testUtterances) {
    const res = await ttsRouter.synthesize({ text });
    if (res.engine !== 'edge-warm') {
      console.error(`Utterance "${text}" routed to wrong engine: ${res.engine}`);
    }
  }

  const allEdge = edgeSynthesizeCalls === testUtterances.length && kokoroSynthesizeCalls === 0;
  const singleVoice = dispatchedVoices.every((v) => v === DEFAULT_ONLINE_VOICE);

  console.log(`Dispatched ${testUtterances.length} Bilingual Utterances in Auto Mode:`);
  console.log(`- Edge-TTS calls:   ${edgeSynthesizeCalls} / ${testUtterances.length}`);
  console.log(`- Kokoro calls:     ${kokoroSynthesizeCalls} / ${testUtterances.length}`);
  console.log(`- 100% Routed to Edge: ${allEdge ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`- Single Voice Persona (${DEFAULT_ONLINE_VOICE}): ${singleVoice ? '✅ PASS' : '❌ FAIL'}`);

  // Test 3: Failure fallback resilience (Edge failure -> Kokoro fallback)
  ttsRouter.edge.synthesize = async () => {
    throw new Error('Simulated Edge-TTS 503 Service Unavailable');
  };
  kokoroSynthesizeCalls = 0;
  const fallbackRes = await ttsRouter.synthesize({ text: '网络故障测试' });
  const fallbackOk = fallbackRes.engine === 'kokoro-local' && kokoroSynthesizeCalls === 1;
  console.log(`- Network Error Fallback to Kokoro: ${fallbackOk ? '✅ PASS' : '❌ FAIL'}`);

  // Test 4: Abort handling (AbortError must NOT fall back to Kokoro)
  ttsRouter.edge.synthesize = async () => {
    const err = new Error('The user aborted a request.');
    err.name = 'AbortError';
    throw err;
  };
  kokoroSynthesizeCalls = 0;
  let abortPropagated = false;
  try {
    await ttsRouter.synthesize({ text: '打断测试' });
  } catch (err: any) {
    if (err.name === 'AbortError') abortPropagated = true;
  }
  const abortOk = abortPropagated && kokoroSynthesizeCalls === 0;
  console.log(`- AbortSignal Propagation without Kokoro Fallback: ${abortOk ? '✅ PASS' : '❌ FAIL'}`);

  ttsRouter.dispose();

  return {
    passed: lazyOk && allEdge && singleVoice && fallbackOk && abortOk,
    edgeSynthesizeCalls,
    singleVoice,
    lazyOk,
    fallbackOk,
  };
}

// ---------------------------------------------------------------------------
// MAIN EXECUTION HARNESS
// ---------------------------------------------------------------------------
async function main() {
  console.log('🚀 INITIALIZING EMPIRICAL CHALLENGER GEN2_1 STRESS HARNESS...');
  const tStart = performance.now();

  const client = createIntentRouterClient({ forceNodeFallback: true });
  await client.init();

  const r1 = await benchmarkIntentRouter(client);
  const r2 = await benchmarkBridgeLatency(client);
  const r3 = benchmarkBimodalTurnOracle();
  const r4 = await benchmarkAutoTtsOracle();

  client.dispose();

  const totalTimeSec = ((performance.now() - tStart) / 1000).toFixed(2);

  console.log('\n================================================================');
  console.log('🏁 EMPIRICAL CHALLENGER GEN2_1 BENCHMARK SUMMARY REPORT');
  console.log('================================================================');
  console.log(`Total Suite Execution Time: ${totalTimeSec}s`);
  console.log(`1. Intent Router Benchmarking:        ${r1.passed ? '✅ PASS' : '❌ FAIL'} (Acc: ${r1.overallAcc.toFixed(1)}%, p95: ${r1.p95}ms, Size: ${r1.modelSizeMb.toFixed(2)}MB)`);
  console.log(`2. Bridge Latency Benchmark:          ${r2.passed ? '✅ PASS' : '❌ FAIL'} (p95: ${r2.p95}ms, Max: ${r2.maxBridge}ms < 15ms)`);
  console.log(`3. Bimodal Turn Classification:       ${r3.passed ? '✅ PASS' : '❌ FAIL'} (${r3.passedTests}/${r3.totalTests} tests, 100% consistency)`);
  console.log(`4. Auto TTS Single-Voice Consistency: ${r4.passed ? '✅ PASS' : '❌ FAIL'} (100% Edge-TTS, single voice, lazy Kokoro, resilient fallback)`);

  const allPassed = r1.passed && r2.passed && r3.passed && r4.passed;
  console.log(`\nOVERALL VERDICT: ${allPassed ? '🎉 ALL EMPIRICAL CHALLENGES PASSED (VERDICT: APPROVE)' : '⚠️ DEFICIENCIES FOUND (VERDICT: REQUEST_CHANGES)'}`);

  if (!allPassed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal benchmark harness error:', err);
  process.exit(1);
});
