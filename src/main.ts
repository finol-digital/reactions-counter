import * as core from '@actions/core'
import { Octokit } from '@octokit/rest'
import {
  ProjectOwner,
  ProjectQueryResponse,
  ProjectItemsQueryResponse,
  GraphQLResponse,
  UpdateMutationResponse
} from './types.js'

const INVALID_PROJECT_URL_MESSAGE =
  'Invalid project URL format. Expected one of: ' +
  'https://github.com/org/repo/projects/number, ' +
  'https://github.com/orgs/org/projects/number, ' +
  'https://github.com/users/user/projects/number'

/**
 * Parses a project URL into the owner of the project and the project number.
 * Projects can be addressed through a repository, an organization, or a user.
 */
function parseProjectUrl(projectUrl: string): {
  owner: ProjectOwner
  projectNumber: number
} {
  const match = projectUrl.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/projects\/(\d+)(?:[/?#]|$)/i
  )
  if (!match) {
    throw new Error(INVALID_PROJECT_URL_MESSAGE)
  }

  const [, scope, name, number] = match
  const projectNumber = parseInt(number, 10)

  // "orgs" and "users" are reserved by GitHub, so they are never account names
  switch (scope.toLowerCase()) {
    case 'orgs':
      return { owner: { type: 'organization', login: name }, projectNumber }
    case 'users':
      return { owner: { type: 'user', login: name }, projectNumber }
    default:
      return {
        owner: { type: 'repository', login: scope, repo: name },
        projectNumber
      }
  }
}

/**
 * Fetches the project ID and all project fields with pagination
 */
async function fetchProject(
  octokit: Octokit,
  owner: ProjectOwner,
  projectNumber: number
): Promise<{
  id: string
  fields: ProjectQueryResponse['owner']['projectV2']['fields']['nodes']
}> {
  // GraphQL rejects unused variables, so $repo is only declared when needed
  const isRepository = owner.type === 'repository'
  const repoVariable = isRepository ? '$repo: String!, ' : ''
  const ownerSelector = isRepository
    ? 'repository(owner: $login, name: $repo)'
    : `${owner.type}(login: $login)`

  const fields: ProjectQueryResponse['owner']['projectV2']['fields']['nodes'] =
    []
  let id = ''
  let cursor: string | null = null
  let hasNextPage = true

  while (hasNextPage) {
    const project: ProjectQueryResponse =
      await octokit.graphql<ProjectQueryResponse>(
        `query getProject($login: String!, ${repoVariable}$number: Int!, $cursor: String) {
        owner: ${ownerSelector} {
          projectV2(number: $number) {
            id
            fields(first: 100, after: $cursor) {
              nodes {
                ... on ProjectV2Field {
                  id
                  name
                  dataType
                }
                ... on ProjectV2IterationField {
                  id
                  name
                  dataType
                }
                ... on ProjectV2SingleSelectField {
                  id
                  name
                  dataType
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        }
      }`,
        {
          login: owner.login,
          ...(owner.type === 'repository' && { repo: owner.repo }),
          number: projectNumber,
          cursor
        }
      )

    if (!project?.owner?.projectV2) {
      throw new Error(
        'Failed to get project data. Response: ' + JSON.stringify(project)
      )
    }

    const { projectV2 } = project.owner
    id = projectV2.id
    fields.push(...projectV2.fields.nodes)
    hasNextPage = projectV2.fields.pageInfo.hasNextPage
    cursor = projectV2.fields.pageInfo.endCursor
  }

  return { id, fields }
}

/**
 * Fetches all project items with pagination
 */
async function fetchAllProjectItems(
  octokit: Octokit,
  projectId: string
): Promise<ProjectItemsQueryResponse['node']['items']['nodes']> {
  const allItems: ProjectItemsQueryResponse['node']['items']['nodes'] = []
  let cursor: string | null = null
  let hasNextPage = true

  while (hasNextPage) {
    const items: ProjectItemsQueryResponse =
      await octokit.graphql<ProjectItemsQueryResponse>(
        `query getProjectItems($projectId: ID!, $cursor: String) {
        node(id: $projectId) {
          ... on ProjectV2 {
            items(first: 100, after: $cursor) {
              nodes {
                id
                content {
                  ... on Issue {
                    id
                    number
                    reactions(first: 100) {
                      nodes {
                        content
                      }
                      pageInfo {
                        hasNextPage
                        endCursor
                      }
                    }
                  }
                }
                fieldValues(first: 100) {
                  nodes {
                    ... on ProjectV2ItemFieldNumberValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      number
                    }
                    ... on ProjectV2ItemFieldTextValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      text
                    }
                    ... on ProjectV2ItemFieldDateValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      date
                    }
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      optionId
                    }
                    ... on ProjectV2ItemFieldIterationValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      iterationId
                    }
                  }
                  pageInfo {
                    hasNextPage
                    endCursor
                  }
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        }
      }`,
        {
          projectId,
          cursor
        }
      )

    allItems.push(...items.node.items.nodes)
    hasNextPage = items.node.items.pageInfo.hasNextPage
    cursor = items.node.items.pageInfo.endCursor
  }

  return allItems
}

/**
 * Fetches all reactions for an issue with pagination
 */
async function fetchAllReactions(
  octokit: Octokit,
  issueId: string,
  existingReactions: Array<{ content: string }>,
  hasNextPage: boolean,
  endCursor: string | null
): Promise<Array<{ content: string }>> {
  if (!hasNextPage) {
    return existingReactions
  }

  const allReactions = [...existingReactions]
  let cursor = endCursor
  let hasMore: boolean = hasNextPage

  while (hasMore) {
    const reactions = await octokit.graphql<{
      node: {
        reactions: {
          nodes: Array<{ content: string }>
          pageInfo: { hasNextPage: boolean; endCursor: string | null }
        }
      }
    }>(
      `query getReactions($issueId: ID!, $cursor: String) {
        node(id: $issueId) {
          ... on Issue {
            reactions(first: 100, after: $cursor) {
              nodes {
                content
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        }
      }`,
      {
        issueId,
        cursor
      }
    )

    allReactions.push(...reactions.node.reactions.nodes)
    hasMore = reactions.node.reactions.pageInfo.hasNextPage
    cursor = reactions.node.reactions.pageInfo.endCursor
  }

  return allReactions
}

/**
 * The main function for the action.
 * Counts reactions on GitHub Issues and updates a corresponding GitHub Project with the count.
 *
 * @returns Resolves when the action is complete.
 */
export async function run(): Promise<void> {
  try {
    const projectUrl = core.getInput('project-url')
    const githubToken = core.getInput('github-token')
    const fieldName = core.getInput('field-name')

    // Initialize Octokit
    const octokit = new Octokit({ auth: githubToken })

    const { owner, projectNumber } = parseProjectUrl(projectUrl)

    // Get project ID and fields using pagination
    const { id: projectId, fields } = await fetchProject(
      octokit,
      owner,
      projectNumber
    )

    // Find the target field
    const targetField = fields.find((field) => field.name === fieldName)
    if (!targetField) {
      throw new Error(`Field "${fieldName}" not found in project`)
    }

    // Get all project items with pagination
    const projectItems = await fetchAllProjectItems(octokit, projectId)

    // Update each item with reaction count
    for (const item of projectItems) {
      // Pull requests and draft issues come back as an empty object
      if (!item.content?.id) continue

      const issue = item.content

      // Get all reactions for this issue (handle pagination if needed)
      const allReactions = await fetchAllReactions(
        octokit,
        issue.id,
        issue.reactions.nodes,
        issue.reactions.pageInfo.hasNextPage,
        issue.reactions.pageInfo.endCursor
      )

      const reactionCount = allReactions.length

      // Find the current value of the target field
      const currentValue = item.fieldValues.nodes.find(
        (value) => value.field?.name === fieldName
      )

      // Only update if the value has changed
      if (currentValue?.number !== reactionCount) {
        await octokit.graphql<GraphQLResponse<UpdateMutationResponse>>(
          `mutation updateProjectItemFieldValue($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: Float!) {
            updateProjectV2ItemFieldValue(
              input: {
                projectId: $projectId
                itemId: $itemId
                fieldId: $fieldId
                value: { number: $value }
              }
            ) {
              projectV2Item {
                id
                fieldValues(first: 100) {
                  nodes {
                    ... on ProjectV2ItemFieldNumberValue {
                      field {
                        ... on ProjectV2Field {
                          id
                          name
                          dataType
                        }
                      }
                      number
                    }
                  }
                  pageInfo {
                    hasNextPage
                    endCursor
                  }
                }
              }
            }
          }`,
          {
            projectId,
            itemId: item.id,
            fieldId: targetField.id,
            value: reactionCount
          }
        )
      }
    }

    core.setOutput('status', 'success')
  } catch (error) {
    // Fail the workflow run if an error occurs
    if (error instanceof Error) {
      core.setFailed(error.message)
    }
  }
}
