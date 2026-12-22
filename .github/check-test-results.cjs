/**
 * Fails on any backend test failure that the original code does not have.
 *
 * `known-test-failures.txt` lists tests that fail the same way on an untouched
 * v4.0.1 on GitHub's machines. Anything else, a suite that could not load or a
 * run with no tests included, is a failure of this fork.
 */
const fs = require('fs');
const path = require('path');

const results = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const known = new Set(
  fs.readFileSync(path.join(__dirname, 'known-test-failures.txt'), 'utf8').split('\n')
);
const root = path.resolve(__dirname, '../backend');

const failures = results.testResults.flatMap((suite) => {
  const file = path.relative(root, suite.name);
  const failed = suite.assertionResults
    .filter((test) => test.status === 'failed')
    .map((test) => [file, ...test.ancestorTitles, test.title].join(' > '));
  return failed.length === 0 && suite.status === 'failed' ? [`${file} (did not load)`] : failed;
});
const unexpected = failures.filter((name) => !known.has(name));

console.log(
  `${results.numPassedTests} passed, ${failures.length - unexpected.length} known failures`
);
unexpected.forEach((name) => console.log(`NEW FAILURE: ${name}`));
if (unexpected.length > 0 || results.numPassedTests === 0) process.exit(1);
