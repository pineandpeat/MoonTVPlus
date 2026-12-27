/* eslint-env jest */
import { resolveSiteName } from '@/lib/site-name';

test.each([undefined, '', '  ', '私人影院', ' 私人影院 '])(
  'uses 映屿 for the old or unset site name %p',
  (value) => expect(resolveSiteName(value)).toBe('映屿')
);

test('keeps a different custom name', () => {
  expect(resolveSiteName('海上放映室')).toBe('海上放映室');
});
