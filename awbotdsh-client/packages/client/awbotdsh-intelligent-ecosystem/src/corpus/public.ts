/**
 * corpus 域公共面：域外（如 intel 情报域）只从这里取共享数据层的只读常量与判定。
 * 这里只做再导出，实现仍在 ./constants.ts。
 */
export {
  CORPUS_BATCH_LIMIT,
  CORPUS_DATASETS,
  CORPUS_DATASET_SPECS,
  CORPUS_SOURCE_NAME,
  CORPUS_SYNC_LIMIT,
  corpusCanContribute,
  corpusCanSync,
  corpusDatasetOf,
  type CorpusDatasetSpec,
  type CorpusScope,
  type CorpusSharing,
} from './constants.ts'
