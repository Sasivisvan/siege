import { runCode } from '../src/services/sandbox/runner';
import { gradeCode, outputsMatch, normalizeOutput } from '../src/services/sandbox/grader';

describe('sandbox runner', () => {
  it('runs JavaScript with stdin', async () => {
    const r = await runCode({ language: 'javascript', code: "const [a,b]=require('fs').readFileSync(0,'utf8').trim().split('\\n').map(Number);console.log(a+b)", stdin: '2\n3\n' });
    expect(r.status).toBe('ok');
    expect(r.stdout.trim()).toBe('5');
  });

  it('runs Python with stdin', async () => {
    const r = await runCode({ language: 'python', code: 'a=int(input());b=int(input());print(a*b)', stdin: '4\n5\n' });
    expect(r.status).toBe('ok');
    expect(r.stdout.trim()).toBe('20');
  });

  it('kills infinite loops at the timeout', async () => {
    const js = await runCode({ language: 'javascript', code: 'while(true){}', timeoutMs: 800 });
    const py = await runCode({ language: 'python', code: 'while True: pass', timeoutMs: 800 });
    expect(js.status).toBe('timeout');
    expect(py.status).toBe('timeout');
    expect(js.durationMs).toBeLessThan(3000);
  });

  it('blocks process creation', async () => {
    const js = await runCode({ language: 'javascript', code: "require('child_process').execSync('echo pwned')" });
    const py = await runCode({ language: 'python', code: "import subprocess; print(subprocess.run(['echo','pwned']))" });
    expect(js.status).toBe('runtime_error');
    expect(js.stdout).not.toContain('pwned');
    expect(py.status).toBe('runtime_error');
    expect(py.stderr).toContain('not allowed');
  });

  it('blocks reading files outside the submission', async () => {
    const js = await runCode({ language: 'javascript', code: "console.log(require('fs').readFileSync('/etc/hosts','utf8'))" });
    const py = await runCode({ language: 'python', code: "print(open('/etc/hosts').read())" });
    expect(js.status).toBe('runtime_error');
    expect(py.status).toBe('runtime_error');
  });

  it('blocks writing files', async () => {
    const js = await runCode({ language: 'javascript', code: "require('fs').writeFileSync('x.txt','x')" });
    const py = await runCode({ language: 'python', code: "open('x.txt','w').write('x')" });
    expect(js.status).toBe('runtime_error');
    expect(py.status).toBe('runtime_error');
  });

  it('blocks Python sockets', async () => {
    const py = await runCode({ language: 'python', code: "import socket; socket.create_connection(('127.0.0.1', 9))" });
    expect(py.status).toBe('runtime_error');
    expect(py.stderr).toContain('not allowed');
  });

  it('does not leak the server environment', async () => {
    process.env.SIEGE_SECRET_PROBE = 'leak';
    const r = await runCode({ language: 'python', code: "import os; print(os.environ.get('SIEGE_SECRET_PROBE'))" });
    expect(r.stdout.trim()).toBe('None');
  });

  it('caps runaway output', async () => {
    const r = await runCode({ language: 'javascript', code: "for(;;) process.stdout.write('x'.repeat(1000))", timeoutMs: 3000 });
    expect(['output_limit', 'timeout']).toContain(r.status);
    expect(r.stdout.length).toBeLessThanOrEqual(64 * 1024);
  });

  it('rejects unsupported languages', async () => {
    const r = await runCode({ language: 'ruby' as any, code: 'puts 1' });
    expect(r.status).toBe('sandbox_error');
  });
});

describe('grader', () => {
  it('normalises whitespace and compares JSON structurally', () => {
    expect(normalizeOutput('a  \r\nb\n\n')).toBe('a\nb');
    expect(outputsMatch('[0, 1]\n', '[0,1]')).toBe(true);
    expect(outputsMatch('true', 'false')).toBe(false);
  });

  const tests = [
    { input: '1 2', expectedOutput: '3', isHidden: false },
    { input: '5 5', expectedOutput: '10', isHidden: false },
    { input: '-1 1', expectedOutput: '0', isHidden: true },
    { input: '100 1', expectedOutput: '101', isHidden: true },
  ];

  it('gives partial credit and hides hidden test data', async () => {
    // wrong for negative numbers
    const code = "const [a,b]=require('fs').readFileSync(0,'utf8').trim().split(' ').map(Number);console.log(a<0?0+1:a+b)";
    const r = await gradeCode({ language: 'javascript', code, testCases: tests, points: 40, includeHidden: true });
    expect(r.totalCount).toBe(4);
    expect(r.passedCount).toBe(3);
    expect(r.score).toBe(30);
    const hidden = r.results.filter((t) => t.hidden);
    expect(hidden).toHaveLength(2);
    hidden.forEach((t) => expect(t.input).toBeUndefined());
    expect(r.results.find((t) => !t.passed)!.status).toBe('wrong_answer');
  });

  it('runs only visible tests for the Run button', async () => {
    const r = await gradeCode({ language: 'python', code: 'a,b=map(int,input().split());print(a+b)', testCases: tests, points: 40, includeHidden: false });
    expect(r.totalCount).toBe(2);
    expect(r.passedCount).toBe(2);
  });
});
