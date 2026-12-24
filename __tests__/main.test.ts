/**
 * Unit tests for the action's main functionality, src/main.ts
 *
 * To mock dependencies in ESM, you can create fixtures that export mock
 * functions and objects. For example, the core module is mocked in this test,
 * so that the actual '@actions/core' module is not imported.
 */
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import * as Octokit from '../__fixtures__/octokit.js'

// Mocks should be declared before the module being tested is imported.
jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@octokit/rest', () => Octokit)

// The module being tested should be imported dynamically. This ensures that the
// mocks are used in place of any actual dependencies.
const { run } = await import('../src/main.js')

describe('Reactions Counter Action', () => {
  beforeEach(() => {
    // Clear all mocks before each test
    jest.clearAllMocks()
  })

  it('should successfully update reaction counts', async () => {
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'project-url':
          return 'https://github.com/test-org/test-repo/projects/1'
        case 'github-token':
          return 'success-token'
        case 'field-name':
          return 'Reactions'
        default:
          return ''
      }
    })

    await run()

    expect(core.setOutput).toHaveBeenCalledWith('status', 'success')
  })

  it.each([
    {
      url: 'https://github.com/test-org/test-repo/projects/1',
      selector: 'repository(owner: $login, name: $repo)',
      variables: { login: 'test-org', repo: 'test-repo' }
    },
    {
      url: 'https://github.com/orgs/test-org/projects/1',
      selector: 'organization(login: $login)',
      variables: { login: 'test-org' }
    },
    {
      url: 'https://github.com/orgs/test-org/projects/1/views/2',
      selector: 'organization(login: $login)',
      variables: { login: 'test-org' }
    },
    {
      url: 'https://github.com/orgs/test-org/projects/1?pane=info',
      selector: 'organization(login: $login)',
      variables: { login: 'test-org' }
    },
    {
      url: 'github.com/test-org/test-repo/projects/1',
      selector: 'repository(owner: $login, name: $repo)',
      variables: { login: 'test-org', repo: 'test-repo' }
    },
    {
      url: 'HTTPS://GitHub.com/Orgs/test-org/projects/1',
      selector: 'organization(login: $login)',
      variables: { login: 'test-org' }
    },
    {
      url: 'https://github.com/users/test-user/projects/1',
      selector: 'user(login: $login)',
      variables: { login: 'test-user' }
    }
  ])('should query the project owner for $url', async (testCase) => {
    const inputs: Record<string, string> = {
      'project-url': testCase.url,
      'github-token': 'success-token',
      'field-name': 'Reactions'
    }
    core.getInput.mockImplementation((name: string) => inputs[name] ?? '')

    await run()

    const [query, variables] = Octokit.graphql.mock.calls[0]
    expect(query).toContain(`owner: ${testCase.selector}`)
    expect((query as string).includes('$repo')).toBe(
      'repo' in testCase.variables
    )
    expect(variables).toEqual({
      ...testCase.variables,
      number: 1,
      cursor: null
    })

    // Only the issue is updated, not the item without issue content
    const mutations = Octokit.graphql.mock.calls.filter(([query]) =>
      (query as string).includes('updateProjectItemFieldValue')
    )
    expect(mutations.map(([, variables]) => variables)).toEqual([
      {
        projectId: 'project-1',
        itemId: 'item-1',
        fieldId: 'field-1',
        value: 2
      }
    ])
    expect(core.setFailed).not.toHaveBeenCalled()
    expect(core.setOutput).toHaveBeenCalledWith('status', 'success')
  })

  it.each([
    { fieldName: 'Reactions', fieldId: 'field-1', page: 'first' },
    { fieldName: 'Votes', fieldId: 'field-2', page: 'second' }
  ])(
    'should find a field on the $page page of fields',
    async ({ fieldName, fieldId }) => {
      const inputs: Record<string, string> = {
        'project-url': 'https://github.com/orgs/test-org/projects/1',
        'github-token': 'paged-token',
        'field-name': fieldName
      }
      core.getInput.mockImplementation((name: string) => inputs[name] ?? '')

      await run()

      const variablesOf = (queryName: string) =>
        Octokit.graphql.mock.calls
          .filter(([query]) => (query as string).includes(`${queryName}(`))
          .map(([, variables]) => variables)
      expect(variablesOf('getProject')).toEqual([
        { login: 'test-org', number: 1, cursor: null },
        { login: 'test-org', number: 1, cursor: 'cursor-1' }
      ])
      expect(variablesOf('updateProjectItemFieldValue')).toEqual([
        { projectId: 'project-1', itemId: 'item-1', fieldId, value: 2 }
      ])
      expect(core.setFailed).not.toHaveBeenCalled()
    }
  )

  it.each([
    'invalid-url',
    'https://notgithub.com/test-org/test-repo/projects/1',
    'https://example.com/github.com/test-org/test-repo/projects/1',
    'https://github.com/orgs/test-org/projects/1abc',
    'https://github.com/orgs/test-org/projects/'
  ])('should reject invalid project URL %s', async (url) => {
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'project-url':
          return url
        case 'github-token':
          return 'success-token'
        case 'field-name':
          return 'Reactions'
        default:
          return ''
      }
    })

    await run()

    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining('Invalid project URL format.')
    )
    expect(Octokit.graphql).not.toHaveBeenCalled()
  })

  it('should handle missing field', async () => {
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'project-url':
          return 'https://github.com/test-org/test-repo/projects/1'
        case 'github-token':
          return 'missing-token'
        case 'field-name':
          return 'Reactions'
        default:
          return ''
      }
    })

    await run()

    expect(core.setFailed).toHaveBeenCalledWith(
      'Field "Reactions" not found in project'
    )
  })

  it('should handle GraphQL errors', async () => {
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'project-url':
          return 'https://github.com/test-org/test-repo/projects/1'
        case 'github-token':
          return 'error-token'
        case 'field-name':
          return 'Reactions'
        default:
          return ''
      }
    })

    await run()

    expect(core.setFailed).toHaveBeenCalledWith('GraphQL Error')
  })

  // Note: Pagination is now implemented in the helper functions
  // The existing functionality tests verify that pagination works correctly
})
