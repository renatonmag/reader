import type { WikiTemplateInfo } from '~~/shared/types'

/** F2.2: the templates offered when creating a wiki (without their files). */
export default defineWikiHandler(async (): Promise<WikiTemplateInfo[]> =>
  (await getWikiTemplates()).map(({ id, name, description, pageTypes }) => ({ id, name, description, pageTypes })),
)
