import { isLinkCodeShaped } from './link-code';

describe('isLinkCodeShaped', () => {
  it.each([
    'ABCDEFGHJK',
    'abcdefghjk',
    'ABCDE-FGHJK',
    'abcde-fghjk',
    '23456-789ZY',
    '  ABCDE-FGHJK\n',
  ])('accepts %j', (text) => {
    expect(isLinkCodeShaped(text)).toBe(true);
  });

  it.each([
    '',
    'Hola',
    'ABCDEFGHJ',
    'ABCDEFGHJKL',
    'ABCDE FGHJK',
    'ABCDE_FGHJK',
    'ABCDEFGHJ0',
    'ABCDEFGHJO',
    'ABCDEFGHJ1',
    'ABCDEFGHJI',
    'abcdefghjo',
    'abcdefghji',
    'gasté 80 mil',
    'mi código es ABCDE-FGHJK',
    '/vincular ABCDE-FGHJK',
  ])('rejects %j', (text) => {
    expect(isLinkCodeShaped(text)).toBe(false);
  });
});
