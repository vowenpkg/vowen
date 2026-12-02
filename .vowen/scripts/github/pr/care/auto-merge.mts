/**
 * @file Enables GitHub auto-merge for authored open PRs in an organization.
 */

import { ghGraphql, runGh } from './gh.mts'

interface PullRequestNode {
  readonly id: string
  readonly number: number
  readonly title: string
  readonly url: string
  readonly repository: {
    readonly nameWithOwner: string
    readonly viewerPermission: string
    readonly viewerDefaultMergeMethod: string
  }
  readonly viewerCanEnableAutoMerge: boolean
  readonly autoMergeRequest: { readonly enabledAt: string } | null
  readonly mergeStateStatus: string
  readonly mergeable: string
}

interface PullRequestEdge {
  readonly cursor: string
  readonly node: PullRequestNode
}

interface SearchPage {
  readonly search: {
    readonly pageInfo: {
      readonly hasNextPage: boolean
      readonly endCursor: string | null
    }
    readonly edges: readonly PullRequestEdge[]
  }
}

export interface AutoMergeResult {
  readonly number: number
  readonly repository: string
  readonly status: 'enabled' | 'already-enabled' | 'skipped' | 'failed'
  readonly detail: string
}

export interface GraphqlRunner {
  (
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<unknown>
}

export function createAutoMergeRunner(
  gh: Parameters<typeof ghGraphql>[2] = runGh,
): GraphqlRunner {
  return (query, variables) => ghGraphql(query, variables, gh)
}

const SEARCH_QUERY =
  'query($query:String!,$cursor:String){search(query:$query,type:ISSUE,first:100,after:$cursor){pageInfo{hasNextPage endCursor}edges{cursor node{... on PullRequest{id number title url viewerCanEnableAutoMerge autoMergeRequest{enabledAt} mergeStateStatus mergeable repository{nameWithOwner viewerPermission viewerDefaultMergeMethod}}}}}}'

const ENABLE_QUERY =
  'mutation($id:ID!,$method:PullRequestMergeMethod!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$method}){pullRequest{number autoMergeRequest{enabledAt}}}}'

function searchQuery(org: string): string {
  return `is:open is:pr author:@me org:${org}`
}

function mutationError(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null)
    return 'GitHub returned no mutation result.'
  const errors = (result as { errors?: readonly { message?: string }[] }).errors
  return errors
    ?.map(error => error.message ?? 'Unknown GraphQL error')
    .join('; ')
}

function parsePage(result: unknown): SearchPage | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const data = (result as { data?: SearchPage }).data
  return data?.search?.edges && data.search.pageInfo ? data : undefined
}

function parseEnabled(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false
  const data = (
    result as {
      data?: {
        enablePullRequestAutoMerge?: {
          pullRequest?: { autoMergeRequest?: { enabledAt?: string } | null }
        }
      }
    }
  ).data
  return Boolean(
    data?.enablePullRequestAutoMerge?.pullRequest?.autoMergeRequest?.enabledAt,
  )
}

export async function enableAuthoredAutoMerge(
  org: string,
  ghGraphqlRunner: GraphqlRunner = createAutoMergeRunner(),
): Promise<readonly AutoMergeResult[]> {
  const results: AutoMergeResult[] = []
  let cursor: string | null = null
  let hasNextPage = true
  while (hasNextPage) {
    let response: unknown
    try {
      response = await ghGraphqlRunner(SEARCH_QUERY, {
        query: searchQuery(org),
        cursor,
      })
    } catch (error) {
      results.push({
        number: 0,
        repository: org,
        status: 'failed',
        detail:
          error instanceof Error ? error.message : 'GitHub search failed.',
      })
      break
    }
    const page = parsePage(response)
    if (!page) {
      results.push({
        number: 0,
        repository: org,
        status: 'failed',
        detail: 'Could not read the authored open PR page.',
      })
      break
    }
    for (const { node: pr } of page.search.edges) {
      const repo = pr.repository.nameWithOwner
      const label = `${repo}#${pr.number}`
      if (!repo.startsWith(`${org}/`)) continue
      if (pr.autoMergeRequest) {
        results.push({
          number: pr.number,
          repository: repo,
          status: 'already-enabled',
          detail: 'Auto-merge is already enabled.',
        })
        continue
      }
      if (
        pr.repository.viewerPermission !== 'WRITE' &&
        pr.repository.viewerPermission !== 'MAINTAIN' &&
        pr.repository.viewerPermission !== 'ADMIN'
      ) {
        results.push({
          number: pr.number,
          repository: repo,
          status: 'skipped',
          detail: 'The authenticated user cannot write to this repository.',
        })
        continue
      }
      if (!pr.viewerCanEnableAutoMerge) {
        results.push({
          number: pr.number,
          repository: repo,
          status: 'skipped',
          detail: `GitHub does not allow auto-merge in state ${pr.mergeStateStatus}/${pr.mergeable}.`,
        })
        continue
      }
      const method = pr.repository.viewerDefaultMergeMethod
      if (!['MERGE', 'SQUASH', 'REBASE'].includes(method)) {
        results.push({
          number: pr.number,
          repository: repo,
          status: 'skipped',
          detail: `Unsupported repository merge method: ${method}.`,
        })
        continue
      }
      let mutation: unknown
      try {
        mutation = await ghGraphqlRunner(ENABLE_QUERY, {
          id: pr.id,
          method,
        })
      } catch (error) {
        results.push({
          number: pr.number,
          repository: repo,
          status: 'failed',
          detail:
            error instanceof Error ? error.message : 'GitHub mutation failed.',
        })
        continue
      }
      const error = mutationError(mutation)
      results.push({
        number: pr.number,
        repository: repo,
        status: error
          ? 'failed'
          : parseEnabled(mutation)
            ? 'enabled'
            : 'failed',
        detail:
          error ??
          (parseEnabled(mutation)
            ? 'Auto-merge enabled.'
            : `${label}: GitHub did not confirm auto-merge.`),
      })
    }
    hasNextPage = page.search.pageInfo.hasNextPage
    cursor = page.search.pageInfo.endCursor
    if (hasNextPage && !cursor) {
      results.push({
        number: 0,
        repository: org,
        status: 'failed',
        detail: 'GitHub returned a next page without a cursor.',
      })
      break
    }
  }
  return results
}
