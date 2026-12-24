import { jest } from '@jest/globals'
import {
  GraphQLResponse,
  ProjectItemsQueryResponse,
  ProjectQueryResponse,
  UpdateMutationResponse,
  PageInfo
} from '../src/types'

const mockPageInfo: PageInfo = {
  hasNextPage: false,
  endCursor: null
}

export const mockProjectQueryResponse: ProjectQueryResponse = {
  owner: {
    projectV2: {
      id: 'project-1',
      fields: {
        nodes: [
          {
            id: 'field-1',
            name: 'Reactions',
            dataType: 'NUMBER'
          }
        ],
        pageInfo: mockPageInfo
      }
    }
  }
}

export const mockProjectItemsResponse: ProjectItemsQueryResponse = {
  node: {
    items: {
      nodes: [
        {
          id: 'item-1',
          content: {
            id: 'issue-1',
            number: 1,
            reactions: {
              nodes: [{ content: '👍' }, { content: '❤️' }],
              pageInfo: mockPageInfo
            }
          },
          fieldValues: {
            nodes: [
              {
                field: {
                  id: 'field-1',
                  name: 'Reactions',
                  dataType: 'NUMBER'
                },
                number: 1
              }
            ],
            pageInfo: mockPageInfo
          }
        },
        {
          // Pull requests and draft issues don't match the Issue fragment
          id: 'item-2',
          content: {} as never,
          fieldValues: { nodes: [], pageInfo: mockPageInfo }
        }
      ],
      pageInfo: mockPageInfo
    }
  }
}

export const mockUpdateMutationResponse: GraphQLResponse<UpdateMutationResponse> =
  {
    data: {
      updateProjectV2ItemFieldValue: {
        projectV2Item: {
          id: 'item-1',
          fieldValues: {
            nodes: [
              {
                field: {
                  id: 'field-1',
                  name: 'Reactions',
                  dataType: 'NUMBER'
                },
                number: 2
              }
            ],
            pageInfo: mockPageInfo
          }
        }
      }
    }
  }

// Shared across instances so that tests can inspect the calls
export const graphql = jest.fn<(...args: unknown[]) => Promise<unknown>>()

export class Octokit {
  options: {
    auth: string
  }

  constructor(options: { auth: string }) {
    this.options = options
  }

  graphql = graphql.mockImplementation(
    async (query: unknown, variables: unknown) => {
      if (typeof query !== 'string') {
        throw new Error('Query must be a string')
      }
      let result
      if (query.includes('updateProjectItemFieldValue')) {
        result = mockUpdateMutationResponse
      } else if (query.includes('getProjectItems')) {
        result = mockProjectItemsResponse
      } else if (query.includes('getProject')) {
        result = mockProjectQueryResponse
        if (this.options.auth.includes('paged')) {
          // The first page has the Reactions field, the second has Votes
          const { cursor } = variables as { cursor: string | null }
          result = structuredClone(mockProjectQueryResponse)
          const { fields } = result.owner.projectV2
          if (cursor === null) {
            fields.pageInfo = { hasNextPage: true, endCursor: 'cursor-1' }
          } else {
            fields.nodes = [
              { id: 'field-2', name: 'Votes', dataType: 'NUMBER' }
            ]
          }
        }
        if (this.options.auth.includes('missing')) {
          result = structuredClone(mockProjectQueryResponse)
          result.owner.projectV2.fields.nodes = []
        }
        if (this.options.auth.includes('error')) {
          throw new Error('GraphQL Error')
        }
      } else if (query.includes('getReactions')) {
        // Mock additional reactions for pagination testing
        result = {
          node: {
            reactions: {
              nodes: [{ content: '🚀' }],
              pageInfo: mockPageInfo
            }
          }
        }
      } else {
        throw new Error(`Unexpected query: ${query}`)
      }
      return result
    }
  )
}
