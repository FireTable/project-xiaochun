// 副作用入口: import '@firetable/project-xiaochun/element' 即注册 <xiaochun-avatar>。
import { defineXiaochunElement } from './avatar-element.js';

defineXiaochunElement();

export { defineXiaochunElement, XIAOCHUN_ELEMENT_TAG } from './avatar-element.js';
export type { XiaochunAvatarElement } from './avatar-element.js';
