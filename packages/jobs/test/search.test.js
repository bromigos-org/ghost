import assert from "node:assert/strict"
import { test } from "node:test"
import { isSearch, searchProblem, SHELL_SEARCH, traitsOf } from "../src/index.js"

const PLAIN = [
  "rg TODO src", "ls", "ls -la", "ls\t-a", "git status", "git log", "git log --oneline -5", "git diff", "git diff --stat HEAD~1 -- src", "git diff-tree --no-commit-id --name-only -r HEAD",
  "rg review . | head -20", "rg review . 2>/dev/null | wc -l", "ls 2>&1 | head -3", "ls && git status; cat a.txt", "ls &>/dev/null", "cd src && ls", "cat < a.txt", "ls \\\n -a", "ls\ncat a.txt",
  "find . -name '*.js' -not -path './node_modules/*' -print", "find . -type f -printf '%s %p\\n'", "find \"$HOME/src\" -name x", "rg \"$HOME\" .", "find $HOME -maxdepth 1",
  "rg '\\$\\{?NAME\\}?' .", "rg 'a > b' .", "rg \"a > b; rm -rf\" .", "rg 'x|y' src", "grep -rn 'foo$' .", "rg $'\\t' src", "git log --format='%h %s'",
  "git diff --output-indicator-new=+", "git log --oneline --exit-code", "git grep -n foo", "git grep -e --open-files-in-pager", "git log -Oorder.txt",
  "rg -e --pre docs", "rg -ne --pre docs", "rg -- --pre docs", "git grep foo -- -O", "rg --pretty x", "rg --pre-glob '*.pdf' x",
  "for f in a.txt b.txt; do cat $f; done", "for d in a b; do rg foo \"./$d\"; done", "for d in a b; do rg foo -- $d; done", "if ls; then git status; fi", "ls {a,b}", "rg foo {src,test}", "rg foo file{1..3}",
  "cat <<EOF\na > b\nX=1\nEOF", "ls # > a.txt", "head -n 5 a.txt >&2", "cat a.txt >/dev/stderr", "grep x <<< 'a > b'", "cat <(ls)",
]
// A line, and what its refusal has to name and advise.
const REFUSED = [
  ["cat a.txt > b.txt", /> b\.txt.*writes a file.*leave it out/], ["cat a.txt >> b", />> b/], ["cat a.txt >| b", />\| b/], ["ls &> b", /&> b/], ["ls >& b", />& b/], ["ls 2>b", /> b/], ["ls>b", /> b/], ["ls <> b", /<> b/], ["> b", /> b/],
  ["cat <<EOF > b\nx\nEOF", /> b/], ["if ls > b; then ls; fi", /> b/], ["{ ls; } > b", /> b/], ["ls > $F", /writes a file/], ["ls > /dev/null > b", /> b/], ["rg $(ls > b) .", /> b/], ["cat \"$(ls > b)\"", /> b/], ["ls `ls > b`", /> b/],
  ["cat < /dev/tcp/host/80", /opens a connection/],
  ["find . -name x -delete", /find -delete.*deletes what it finds.*without it/], ["find . '-delete'", /-delete/], ["find . -del\\ete", /-delete/], ["find . \"-de\"lete", /-delete/], ["find . $'-\\x64elete'", /-delete/], ["find . -d\\\nelete", /-delete/],
  ["find . -exec rm {} +", /-exec.*runs a command/], ["find . -execdir a \\;", /-execdir/], ["find . -ok a \\;", /-ok/], ["find . -okdir a \\;", /-okdir/],
  ["find . -fprint a", /-fprint.*writes a file.*-print/], ["find . -fprint0 a", /-fprint0/], ["find . -fprintf a x", /-fprintf/], ["find . -fls a", /-fls/],
  ["find . -{delete,print}", /filled in/], ["find . {-,}delete", /filled in/], ["find . {,..0}delete", /filled in/],
  ["for f in -delete; do find . $f; done", /filled in.*write that word out/], ["find . $_", /^\$_ is filled in/], ["find . \"$@\"", /filled in/], ["find . $BASH_EXECUTION_STRING # -delete", /filled in/], ["find . ${A:-x}", /filled in/], ["find . $(cat a)", /filled in/], ["find . \"src/$(cat a)\" -$b", /filled in/], ["find . src/$f", /^src\/\$f is/],
  ["rg --pre ./a x", /rg --pre.*starts a program/], ["rg --pre=./a x", /rg --pre/], ["rg x . --pre ./a", /rg --pre/], ["rg -ge --pre ./a x", /rg --pre/], ["rg --hostname-bin ./a x", /--hostname-bin/], ["ls | rg --pre cat x", /rg --pre/], ["rg x $(ls -a)", /^\$\(ls -a\) is filled in.*after --/], ["for d in a; do rg x $d; done", /after --/],
  ["git grep -O x", /git grep -O.*use -l/], ["git grep -Oless x", /-Oless/], ["git grep -nO x", /-nO/], ["git grep -5Ocat x", /-5O/], ["git grep --open-files-in-pager=a x", /--open-files-in-pager/], ["git grep --open=a x", /--open/], ["git grep --op x", /--op/],
  ["git log --output=a", /git log --output.*writes a file/], ["git show --output a", /git show --output/], ["git diff --output=a", /git diff --output/], ["git diff-tree --output=a HEAD", /--output/], ["git log -p --outp=a", /--outp/], ["git diff --ext-diff", /--ext-diff.*starts a program/], ["git log -p --ext-diff", /--ext-diff/],
  ["gh pr view 3 --web", /gh pr --web.*opens a browser/], ["gh issue list -w", /gh issue -w/], ["gh pr view 3 -cw", /-cw/], ["gh workflow view a --web=true", /--web/],
  ["export GIT_EXTERNAL_DIFF=./a; git diff", /export.*sets a variable.*value itself/], ["PATH=.; ls", /PATH=/], ["ls; X=1", /X=/], ["path=(.); ls", /path=/], ["a[0]=1; ls", /a=/], ["ls ${PATH::=.}; ls", /PATH::=/], ["ls ${PATH:=.}", /PATH:=/], ["declare X=1; ls", /declare/], ["for PATH in .; do ls; done", /for PATH/], ["for path in .; do ls; done", /for path/], ["for a PATH in x y; do ls; done", /for PATH/],
]

test("a plain search stays one, with its pipes, chains and quiet redirects", () => {
  for (const line of PLAIN) {
    assert.equal(searchProblem(line), null, line)
    assert.equal(isSearch(line), true, line)
    assert.equal(traitsOf("shell", line).readOnly, true, line)
  }
  // `gh` is on no list here; what it reads is not refused either.
  for (const line of ["gh run list -w ci.yml", "gh pr view 3 --json files"]) assert.equal(searchProblem(line), null, line)
})

test("a line that writes or starts something is refused, and its labels say the same", () => {
  for (const [line, says] of REFUSED) {
    const problem = searchProblem(line)
    assert.ok(problem, line)
    assert.match(`${problem.what} ${problem.why}: ${problem.instead}`, says, line)
    assert.equal(isSearch(line), false, line)
    assert.equal(traitsOf("bash", line).destructive, true, line)
    assert.equal(traitsOf("bash", line).parallelSafe, false, line)
  }
})

test("a program that is not on the list is no search, however it is written", () => {
  for (const line of ["rm -rf .", "ls; rm a", "rg x | xargs rm", "ls\nrm a", "cat $(rm a)", "rg `rm a` .", "cat <(rm a)", "'ls' x", "lsof", "git difftool -x a", "git logs", "git diff && npm test", "FOO=1 ls", "f() { rm a; }; f", "$X", "", "   ", "cat <<E\n$(rm a)\nE", "(( a = 1 )); ls", "ls ${x:-$(rm a)}"])
    assert.equal(isSearch(line), false, line)
  assert.equal(isSearch(undefined), false)
  assert.equal(isSearch("gh run list"), false)
  assert.equal(isSearch("gh run list | head -3", [...SHELL_SEARCH, "gh run list*"]), true, "another list")
})

test("a line cut short or full of brackets is read without an end-less loop", () => {
  for (const line of ["ls '", "ls \"", "ls \"$(", "ls `", "ls ${", "ls $((", "ls \\", "ls $'", "cat <<EOF", "ls >", "((", "ls (", ")", "$(".repeat(50_000), "`".repeat(9), "[[ a > b ]] && ls"]) {
    searchProblem(line)
    isSearch(line)
  }
  assert.match(searchProblem(`ls ${"$(ls ".repeat(40)}${")".repeat(40)}`).why, /too deep/)
  assert.equal(searchProblem("[[ a > b ]] && ls"), null, "a comparison is no redirect")
  assert.ok(searchProblem("[[ -f a ]] && ls > b"))
})

test("GitHub's records are read with gh, and a browser is not opened", () => {
  assert.equal(traitsOf("shell", "gh pr view 3 --json files | head -5").readOnly, true)
  for (const line of ["gh pr view 3 --web", "gh run view 12 -w", "gh pr diff 3 > a.txt"]) assert.equal(traitsOf("shell", line).destructive, true, line)
})
