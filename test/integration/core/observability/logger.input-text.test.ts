import { CombinedGraphQLErrors } from '@apollo/client/errors';

import logger from '@/lib/logger';
import { sentryCalls } from '@/test/helpers';

const TEXT = 'zebra crossing by my flat';

function sent() {
  return sentryCalls.exceptions.map(({ exception }) => {
    const e = exception as Error;
    return `${e.name} ${e.message} ${e.stack}`;
  });
}

describe('captureException and errors that quote their input', () => {
  it.each([[[null]], ['oops'], [{}]])('still reports a GraphQL error whose errors are %j', (errors) => {
    const error = Object.assign(new Error(TEXT), { name: 'CombinedGraphQLErrors', errors });
    expect(() => logger.captureException(error)).not.toThrow();
    expect(sent()[0]).not.toContain('zebra');
  });

  it.each([
    ['a JSON parse error', new SyntaxError(`Unexpected token in "${TEXT}"`)],
    [
      'a GraphQL error',
      new CombinedGraphQLErrors({
        errors: [{ message: `Variable "$q" got invalid value "${TEXT}"`, extensions: { code: 'BAD_USER_INPUT' } }],
      }),
    ],
  ])('reports %s without the quoted text', (_, error) => {
    logger.captureException(error);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toContain(error.name);
    expect(sent()[0]).not.toContain('zebra');
  });
});
