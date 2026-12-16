/** 生成脚本的对外形状：测试只复用渲染/替换，不重复生成逻辑。 */
export declare function renderProtocolBlock(): Promise<string>
export declare function applyProtocolBlock(source: string): Promise<string>
