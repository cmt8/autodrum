// Publish the committed static site without checking out a second branch.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit']
}).trim();

git('fetch', 'origin', 'refs/heads/main:refs/remotes/origin/main',
  'refs/heads/gh-pages:refs/remotes/origin/gh-pages');
const source = git('rev-parse', 'refs/remotes/origin/main');
const previous = git('rev-parse', 'refs/remotes/origin/gh-pages');
if (git('rev-parse', 'HEAD') !== source || git('status', '--porcelain', '--', 'docs/')) {
  throw new Error('Commit the site changes and sync with origin/main before deploying.');
}

const tree = git('rev-parse', source + ':docs');
for (const file of ['index.html', '.nojekyll']) git('cat-file', '-e', tree + ':' + file);
if (tree === git('rev-parse', previous + '^{tree}')) {
  console.log('GitHub Pages already has this version of the studio.');
} else {
  const release = git('commit-tree', tree, '-p', previous, '-m',
    'Publish the AutoDrum studio from ' + source.slice(0, 7));
  git('push', 'origin', release + ':refs/heads/gh-pages');
  console.log('Pushed ' + release.slice(0, 7) + ' to gh-pages. Check the deployment in GitHub Actions.');
}
