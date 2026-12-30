import {
  EVENT_DIET_CHANGED,
  type AddInventoryItemInput,
  type AddRegimeEntryInput,
  type BatchWithRequirements,
  type CalculateRecipeMacrosResult,
  type CompleteBatchOptions,
  type ConsumeRegimeEntryOptions,
  type CreateBatchInput,
  type CreateRecipeInput,
  type DietActiveContext,
  type DietSnapshot,
  type ExtensionRpcApi,
  type InventoryItem,
  type Recipe,
  type RecipeIngredient,
  type RegimeDayView,
  type RegimeEntryView,
  type RestockInventoryItemInput,
  type RestockResult,
  type UpdateBatchInput,
  type UpdateInventoryItemInput,
  type UpdateRecipeInput,
  type UpdateRegimeEntryInput
} from '../shared/types'

export interface AddRecipeImageInput {
  filename: string
  base64?: string
  sourcePath?: string
}

export interface AddRecipeImageResult {
  imagePath: string
  markdown: string
}

export interface ReadRecipeImageResult {
  dataUrl: string
  mimeType: string
}

export interface DeleteResult {
  deleted: true
  id: string
}

export interface DeleteRegimeEntryResult {
  deleted: true
  id: string
  date: string
}

export interface DeleteRecipeImageResult {
  deleted: true
  imagePath: string
}

export interface DietRpcClient {
  getSnapshot: () => Promise<DietSnapshot>
  getBatchDetail: (id: string) => Promise<BatchWithRequirements>
  calculateRecipeMacros: (ingredients: RecipeIngredient[]) => Promise<CalculateRecipeMacrosResult>
  readRecipeImage: (recipeId: string, imagePath: string) => Promise<ReadRecipeImageResult>
  addInventoryItem: (input: AddInventoryItemInput) => Promise<InventoryItem>
  updateInventoryItem: (id: string, patch: UpdateInventoryItemInput) => Promise<InventoryItem>
  restockInventoryItem: (input: RestockInventoryItemInput) => Promise<RestockResult>
  deleteInventoryItem: (id: string) => Promise<DeleteResult>
  createRecipe: (input: CreateRecipeInput) => Promise<Recipe>
  updateRecipe: (id: string, patch: UpdateRecipeInput) => Promise<Recipe>
  deleteRecipe: (id: string) => Promise<DeleteResult>
  addRecipeImage: (recipeId: string, input: AddRecipeImageInput) => Promise<AddRecipeImageResult>
  deleteRecipeImage: (recipeId: string, imagePath: string) => Promise<DeleteRecipeImageResult>
  createBatch: (input: CreateBatchInput) => Promise<BatchWithRequirements>
  updateBatch: (id: string, patch: UpdateBatchInput) => Promise<BatchWithRequirements>
  completeBatch: (id: string, opts?: CompleteBatchOptions) => Promise<BatchWithRequirements>
  cancelBatch: (id: string) => Promise<BatchWithRequirements>
  deleteBatch: (id: string) => Promise<DeleteResult>
  duplicateBatch: (id: string, title?: string) => Promise<BatchWithRequirements>
  getRegimeDay: (date: string) => Promise<RegimeDayView>
  addRegimeEntry: (input: AddRegimeEntryInput) => Promise<RegimeEntryView>
  updateRegimeEntry: (
    date: string,
    id: string,
    patch: UpdateRegimeEntryInput
  ) => Promise<RegimeEntryView>
  consumeRegimeEntry: (
    date: string,
    id: string,
    opts?: ConsumeRegimeEntryOptions
  ) => Promise<RegimeEntryView>
  unconsumeRegimeEntry: (date: string, id: string) => Promise<RegimeEntryView>
  deleteRegimeEntry: (date: string, id: string) => Promise<DeleteRegimeEntryResult>
  setActiveContext: (context: DietActiveContext) => Promise<DietActiveContext>
  onChanged: (handler: () => void) => () => void
}

export function createDietRpcClient(rpc: ExtensionRpcApi): DietRpcClient {
  return {
    getSnapshot: () => rpc.call<DietSnapshot>('diet.getSnapshot'),
    getBatchDetail: (id) => rpc.call<BatchWithRequirements>('diet.getBatchDetail', { id }),
    calculateRecipeMacros: (ingredients) =>
      rpc.call<CalculateRecipeMacrosResult>('diet.calculateRecipeMacros', { ingredients }),
    readRecipeImage: (recipeId, imagePath) =>
      rpc.call<ReadRecipeImageResult>('diet.readRecipeImage', { recipeId, imagePath }),
    addInventoryItem: (input) => rpc.call<InventoryItem>('diet.addInventoryItem', input),
    updateInventoryItem: (id, patch) =>
      rpc.call<InventoryItem>('diet.updateInventoryItem', { id, ...patch }),
    restockInventoryItem: (input) => rpc.call<RestockResult>('diet.restockInventoryItem', input),
    deleteInventoryItem: (id) => rpc.call<DeleteResult>('diet.deleteInventoryItem', { id }),
    createRecipe: (input) => rpc.call<Recipe>('diet.createRecipe', input),
    updateRecipe: (id, patch) => rpc.call<Recipe>('diet.updateRecipe', { id, ...patch }),
    deleteRecipe: (id) => rpc.call<DeleteResult>('diet.deleteRecipe', { id }),
    addRecipeImage: (recipeId, input) =>
      rpc.call<AddRecipeImageResult>('diet.addRecipeImage', { recipeId, ...input }),
    deleteRecipeImage: (recipeId, imagePath) =>
      rpc.call<DeleteRecipeImageResult>('diet.deleteRecipeImage', { recipeId, imagePath }),
    createBatch: (input) => rpc.call<BatchWithRequirements>('diet.createBatch', input),
    updateBatch: (id, patch) => rpc.call<BatchWithRequirements>('diet.updateBatch', { id, ...patch }),
    completeBatch: (id, opts) =>
      rpc.call<BatchWithRequirements>('diet.completeBatch', {
        id,
        ...(opts?.preparedAt !== undefined ? { preparedAt: opts.preparedAt } : {})
      }),
    cancelBatch: (id) => rpc.call<BatchWithRequirements>('diet.cancelBatch', { id }),
    deleteBatch: (id) => rpc.call<DeleteResult>('diet.deleteBatch', { id }),
    duplicateBatch: (id, title) =>
      rpc.call<BatchWithRequirements>('diet.duplicateBatch', {
        id,
        ...(title !== undefined ? { title } : {})
      }),
    getRegimeDay: (date) => rpc.call<RegimeDayView>('diet.getRegimeDay', { date }),
    addRegimeEntry: (input) => rpc.call<RegimeEntryView>('diet.addRegimeEntry', input),
    updateRegimeEntry: (date, id, patch) =>
      rpc.call<RegimeEntryView>('diet.updateRegimeEntry', { date, id, ...patch }),
    consumeRegimeEntry: (date, id, opts) =>
      rpc.call<RegimeEntryView>('diet.consumeRegimeEntry', {
        date,
        id,
        ...(opts?.consumedAt !== undefined ? { consumedAt: opts.consumedAt } : {})
      }),
    unconsumeRegimeEntry: (date, id) =>
      rpc.call<RegimeEntryView>('diet.unconsumeRegimeEntry', { date, id }),
    deleteRegimeEntry: (date, id) =>
      rpc.call<DeleteRegimeEntryResult>('diet.deleteRegimeEntry', { date, id }),
    setActiveContext: (context) => rpc.call<DietActiveContext>('diet.setActiveContext', context),
    onChanged: (handler) =>
      rpc.onEvent((event) => {
        if (event.event === EVENT_DIET_CHANGED) {
          handler()
        }
      })
  }
}
