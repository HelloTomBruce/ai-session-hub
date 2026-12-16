import { deleteVaultItem } from '../../utils/knowledge-migration'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing id param' })
  }

  const deleted = await deleteVaultItem(id)
  if (!deleted) {
    throw createError({ statusCode: 404, statusMessage: 'Knowledge item not found' })
  }
  return {
    success: true
  }
})
