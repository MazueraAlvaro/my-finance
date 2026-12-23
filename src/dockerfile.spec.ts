import { readFileSync } from 'fs';
import { join } from 'path';

describe('Dockerfile', () => {
  it('runs the bot in the owner timezone, since dates are local', () => {
    const dockerfile = readFileSync(join(__dirname, '../Dockerfile'), 'utf8');
    const runtime = dockerfile.split(/^FROM /m).at(-1);

    expect(runtime).toMatch(/^ENV TZ=America\/Bogota$/m);
  });
});
