import { isPlainObject } from '../../objects/plain-object.mts'

export interface ActionsLockBlobRequest {
  readonly owner: string
  readonly repository: string
  readonly commit: string
  readonly path: string
}

export interface ActionsLockBlob {
  readonly oid: string
  readonly byteSize: number
  readonly isBinary: boolean
  readonly isTruncated: boolean
  readonly text: string | undefined
}

export interface ActionsLockGraphQLResponse {
  readonly data?: Record<string, unknown> | undefined
  readonly errors?: ReadonlyArray<{ readonly message: string }> | undefined
}

export type ActionsLockGraphQLQuery = (
  query: string,
  variables: Record<string, string>,
) => Promise<ActionsLockGraphQLResponse>

export interface ActionsLockBlobReader {
  readonly readBlobs: (
    requests: readonly ActionsLockBlobRequest[],
  ) => Promise<ReadonlyArray<ActionsLockBlob | undefined>>
}

const maximumGraphQLUrlBytes = 7500
const maximumManifestBytes = 256 * 1024
const maximumBlobsPerQuery = 4

// TODO: Share the GraphQL blob query helper with the other workflow lock tools.
export async function readActionsLockBlobs(config: {
  readonly executeGraphQL: ActionsLockGraphQLQuery
  readonly requests: readonly ActionsLockBlobRequest[]
}): Promise<ReadonlyArray<ActionsLockBlob | undefined>> {
  const output: Array<ActionsLockBlob | undefined> = []
  for (let start = 0; start < config.requests.length;) {
    let end = start + 1
    while (end <= config.requests.length) {
      const candidate = config.requests.slice(start, end)
      if (
        candidate.length > maximumBlobsPerQuery ||
        graphQLUrlLength(buildBlobQuery(candidate)) > maximumGraphQLUrlBytes
      ) {
        end -= 1
        break
      }
      end += 1
    }
    if (end === start) {
      throw new Error('GitHub manifest query exceeds the URL size limit')
    }
    const batch = config.requests.slice(start, end)
    const { query, variables } = buildBlobQuery(batch)
    const response = await config.executeGraphQL(query, variables)
    if (response.errors?.length) {
      throw new Error(response.errors.map(error => error.message).join('; '))
    }
    for (let index = 0; index < batch.length; index += 1) {
      const repository = response.data?.[`b${index}`]
      if (!isPlainObject(repository)) {
        throw new Error(
          `${batch[index]!.owner}/${batch[index]!.repository}: manifest repository is missing or not visible`,
        )
      }
      const object = repository['object']
      if (object === null || object === undefined) {
        output.push(undefined)
        continue
      }
      if (!isPlainObject(object) || object['__typename'] !== 'Blob') {
        throw new Error(
          `${batch[index]!.owner}/${batch[index]!.repository}:${batch[index]!.path}: manifest is not a Git blob`,
        )
      }
      const blob = parseBlob(object, batch[index]!)
      output.push(blob)
    }
    start = end
  }
  return output
}

function buildBlobQuery(requests: readonly ActionsLockBlobRequest[]): {
  readonly query: string
  readonly variables: Record<string, string>
} {
  const variables: Record<string, string> = Object.create(null)
  const declarations: string[] = []
  const fields: string[] = []
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index]!
    const owner = `owner${index}`
    const repository = `repository${index}`
    const expression = `expression${index}`
    variables[owner] = request.owner
    variables[repository] = request.repository
    variables[expression] = `${request.commit}:${request.path}`
    declarations.push(
      `$${owner}: String!`,
      `$${repository}: String!`,
      `$${expression}: String!`,
    )
    fields.push(
      `b${index}: repository(owner: $${owner}, name: $${repository}) { object(expression: $${expression}) { __typename ... on Blob { oid byteSize isBinary isTruncated text } } }`,
    )
  }
  return {
    query: `query(${declarations.join(', ')}) { ${fields.join(' ')} }`,
    variables,
  }
}

function graphQLUrlLength(input: {
  readonly query: string
  readonly variables: Record<string, string>
}): number {
  const url = new URL('https://api.github.com/graphql')
  url.searchParams.set('query', input.query)
  url.searchParams.set('variables', JSON.stringify(input.variables))
  return Buffer.byteLength(url.toString(), 'utf8')
}

function parseBlob(
  value: Record<string, unknown>,
  request: ActionsLockBlobRequest,
): ActionsLockBlob {
  const { oid, byteSize, isBinary, isTruncated, text } = value
  if (
    typeof oid !== 'string' ||
    typeof byteSize !== 'number' ||
    !Number.isSafeInteger(byteSize) ||
    typeof isBinary !== 'boolean' ||
    typeof isTruncated !== 'boolean' ||
    !(typeof text === 'string' || text === undefined)
  ) {
    throw new Error(
      `${request.owner}/${request.repository}:${request.path}: GitHub returned incomplete manifest metadata`,
    )
  }
  if (byteSize > maximumManifestBytes) {
    throw new Error(
      `${request.owner}/${request.repository}:${request.path}: manifest exceeds the ${maximumManifestBytes}-byte limit`,
    )
  }
  if (isBinary || isTruncated || text === undefined) {
    throw new Error(
      `${request.owner}/${request.repository}:${request.path}: manifest is binary or truncated`,
    )
  }
  if (Buffer.byteLength(text, 'utf8') !== byteSize) {
    throw new Error(
      `${request.owner}/${request.repository}:${request.path}: manifest byte size does not match GitHub metadata`,
    )
  }
  return { oid, byteSize, isBinary, isTruncated, text }
}
