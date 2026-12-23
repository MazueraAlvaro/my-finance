import { readFileSync } from 'fs';
import { join } from 'path';

describe('Dockerfile', () => {
  it('runs the bot in the owner timezone, since dates are local', () => {
    const dockerfile = readFileSync(join(__dirname, '../Dockerfile'), 'utf8');
    const runtime = dockerfile.split(/^FROM /m).at(-1);

    expect(runtime).toMatch(/^ENV TZ=America\/Bogota$/m);
  });

  it('installs exactly what the lockfile says', () => {
    const read = (name: string) =>
      readFileSync(join(__dirname, '..', name), 'utf8');
    const build = read('Dockerfile').split(/^FROM /m)[1];

    expect(build).toMatch(/^COPY package\.json package-lock\.json \.\/$/m);
    expect(build).toMatch(/^RUN npm ci$/m);
    // Or `COPY . .` would put the host's modules over the installed ones.
    expect(read('.dockerignore')).toMatch(/^node_modules$/m);
  });
});
