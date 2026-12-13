import type { DocumentKind, OfficeFormat } from "./contract"
/** 供 `registry.ts` 在注册 / 注销引擎时同步扩展名映射。 */
export declare function setExtensionFormat(extension: string, format: string): void
export declare function deleteExtensionsOfFormat(format: string): void
export declare function setFormatKind(format: string, kind: DocumentKind): void
export declare function deleteFormatKind(format: string): void
export declare function formatKind(format: string): DocumentKind | undefined
export declare function extensionOf(path: string): string
export declare function kindOfPath(path: string): DocumentKind
/** 新建文档时的默认扩展名。 */
export declare function defaultExtension(kind: DocumentKind): string
export declare function officeFormatOf(path: string): OfficeFormat | undefined
