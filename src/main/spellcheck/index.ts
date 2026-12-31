export {
  DictionaryStore,
  compareDictionaryWords,
  getDictionaryPath,
  normalizeDictionaryWords,
  validateDictionaryWord,
  type WordValidationResult
} from './store'
export {
  SpellcheckService,
  type SpellcheckServiceOptions,
  type SpellcheckSessionAdapter
} from './service'
export {
  MAX_DICTIONARY_SUGGESTIONS,
  buildEditorContextMenuPayload,
  executeEditorContextMenuAction,
  type ContextMenuParamsLike,
  type EditorContextWebContentsLike
} from './context-menu'
