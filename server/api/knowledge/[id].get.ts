import { getVaultItem } from '../../utils/knowledge-migration'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing id param' })
  }

  const item = await getVaultItem(id)
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: 'Knowledge item not found' })
  }

  return {
    success: true,
    data: item
  }
})
