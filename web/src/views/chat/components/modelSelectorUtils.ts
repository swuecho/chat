import { API_TYPES, API_TYPE_DISPLAY_NAMES } from '../../../constants/apiTypes'
import type { ApiType } from '../../../constants/apiTypes'

export const getInitialModelState = (sessionModel?: string, defaultModel?: string) => {
  return {
    initialModel: sessionModel ?? defaultModel,
    shouldCommit: Boolean(sessionModel),
  }
}

const PROVIDER_ORDER: string[] = Object.values(API_TYPES)

function providerRank(apiType: string) {
  const index = PROVIDER_ORDER.indexOf(apiType)
  return index === -1 ? 999 : index
}

function providerLabel(apiType: string) {
  return API_TYPE_DISPLAY_NAMES[apiType as ApiType] || apiType.charAt(0).toUpperCase() + apiType.slice(1)
}

// Groups enabled models by provider (in API_TYPES order), each group sorted by orderNumber.
export function groupEnabledModelsByProvider(models: Chat.ChatModel[]) {
  const byApiType: Record<string, Chat.ChatModel[]> = {}
  for (const model of models) {
    if (!model.isEnable)
      continue
    const apiType = model.apiType || 'unknown'
    ;(byApiType[apiType] ??= []).push(model)
  }

  return Object.keys(byApiType)
    .sort((a, b) => providerRank(a) - providerRank(b))
    .map(apiType => ({
      type: apiType,
      label: providerLabel(apiType),
      models: byApiType[apiType].sort((a, b) => (a.orderNumber || 0) - (b.orderNumber || 0)),
    }))
}
