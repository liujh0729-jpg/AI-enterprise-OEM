/**
 * AI Word 文档域的数据类型：文档项目、章节与本地库结构。
 * 章节字段与标书章节同构（标题 / 层级 / 目标字数 / 提示词 / 技能 / 知识库 / 正文 / 状态），
 * 便于文档中心与标书场景共用一套逐章生成流程。
 */
/** 章节生成状态：pending 待生成、generating 生成中、done 已生成、failed 失败。 */
export type WordSectionStatus = 'pending' | 'generating' | 'done' | 'failed';
/** 文档大纲中的一个章节。 */
export interface WordSection {
    id: string;
    title: string;
    /** 层级 1-6，1 为一级标题。 */
    level: number;
    /** 本章目标字数；0 表示不限制。 */
    targetChars: number;
    /** 模型给出或用户填写的本章写作要点。 */
    brief: string;
    /** 本章默认提示词；用户改写后只影响本章。 */
    prompt: string;
    /** 绑定的技能名（ctx.skills 里的技能）。 */
    skills: string[];
    /** 绑定的知识库项目名；空数组表示不绑定。 */
    knowledge: string[];
    /** 本章正文（Markdown）。 */
    content: string;
    status: WordSectionStatus;
    error: string;
    updatedAt: string;
}
/** 项目类型：普通文档，或从招标原文创建的标书文档。 */
export type WordProjectKind = 'document' | 'bid';
/** 一个 Word 文档项目：从素材到大纲确认再到逐章正文。 */
export interface WordProject {
    id: number;
    kind: WordProjectKind;
    title: string;
    /** 素材原文（招标原文、资料、要求等）。 */
    sourceText: string;
    /** 从招标原文读出的评分办法 / 资格要求摘要；普通文档为空。 */
    requirements: string;
    targetMin: number;
    targetMax: number;
    /** 大纲来源：extracted 模型从素材抽取，generated 按常规结构生成，空串表示尚未生成。 */
    outlineSource: 'extracted' | 'generated' | '';
    outlineConfirmed: boolean;
    sections: WordSection[];
    model: string;
    createdAt: string;
    updatedAt: string;
}
/** 本地库文件结构（word-projects.json）。 */
export interface WordDatabase {
    version: 1;
    nextId: number;
    projects: WordProject[];
}
