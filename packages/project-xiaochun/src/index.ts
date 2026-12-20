export { createXiaochun } from './client.js';
export type {
  XiaochunOptions,
  XiaochunInstance,
  XiaochunEvents,
  XiaochunError,
  XiaochunErrorCode,
  XiaochunPosition,
  XiaochunLazy,
  XiaochunBoxEvent,
  XiaochunResizeLimits,
  XiaochunAudioOptions,
  XiaochunAudioSource,
  XiaochunAudioStream,
} from './client.js';
// 注意: 这里只导出 define 函数, 不自动注册 (保持 sideEffects: false 友好)。需要自定义元素请 import '@firetable/project-xiaochun/element'。
export { defineXiaochunElement, XIAOCHUN_ELEMENT_TAG } from './avatar-element.js';
export type { XiaochunAvatarElement } from './avatar-element.js';
export * from './protocol.js';
export { toProtocolUrl, parseProtocolUrl, XIAOCHUN_PROTOCOL_SCHEME } from './protocol-url.js';
export type {
  XiaochunSpeakAction,
  XiaochunMotionAction,
  XiaochunGroupAction,
  XiaochunExpressionAction,
  XiaochunCameraAction,
  XiaochunStopAction,
  XiaochunProtocolAction,
} from './protocol-url.js';
