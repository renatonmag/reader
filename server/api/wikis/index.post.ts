import { z } from 'zod'

const body = z.object({ name: wikiNameSchema, template: z.string() })

/** F2.4: creates the repo from a template, then the row. */
export default defineWikiHandler(async (event, ownerId) => {
  const { name, template: templateId } = await readValidBody(event, body)
  const template = await getWikiTemplate(templateId)
  if (!template) throw new WikiError(400, 'invalid', 'Pick a template.', 'template')
  const wiki = await wikiStore.create(
    ownerId,
    { name, template: template.id },
    (n) => seedFiles(template, n),
    `Create wiki from template ${template.name}`,
  )
  setResponseStatus(event, 201)
  return withPageCount(wiki)
})
