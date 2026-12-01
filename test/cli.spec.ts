import { describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';

const cli = new URL('../bin/cli.js', import.meta.url).pathname;

function run(args: string[]): { status: number; stdout: string; stderr: string } {
    try {
        const stdout = execFileSync('node', [cli, ...args], { encoding: 'utf8' });
        return { status: 0, stdout, stderr: '' };
    } catch (error: any) {
        return {
            status: error.status ?? 1,
            stdout: String(error.stdout ?? ''),
            stderr: String(error.stderr ?? ''),
        };
    }
}

type Exit = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };

// Spawn the CLI and close our end of its stdout after `lines` lines,
// which is exactly what `| head -n <lines>` does.
function runLikeHead(args: string[], lines: number): Promise<Exit> {
    return new Promise((resolve) => {
        const child = spawn('node', [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
            if (stdout.split('\n').length > lines) child.stdout.destroy();
        });
        child.on('exit', (code, signal) => {
            const head = stdout.split('\n').slice(0, lines).join('\n');
            resolve({ code, signal, stdout: head, stderr });
        });
    });
}

// Spawn the CLI with a small heap and a consumer that stops reading for a while.
// A CLI that ignores backpressure buffers everything in memory and crashes.
function runWithSlowConsumer(args: string[], heapMb: number, pauseMs: number): Promise<Exit & { lines: number }> {
    return new Promise((resolve) => {
        const child = spawn('node', [`--max-old-space-size=${heapMb}`, cli, ...args], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let lines = 0;
        let stderr = '';
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.stdout.pause();
        setTimeout(() => {
            child.stdout.on('data', (chunk: Buffer) => {
                for (const byte of chunk) if (byte === 10) lines++;
            });
            child.stdout.resume();
        }, pauseMs);
        child.on('close', (code, signal) => resolve({ code, signal, stdout: '', stderr, lines }));
    });
}

describe('cli', () => {
    it('generates permutations for a valid alphabet and length', () => {
        const { status, stdout } = run(['-a', 'ab', '-l', '2']);
        expect(status).toBe(0);
        expect(stdout.trim().split('\n')).toEqual(['a', 'b', 'aa', 'ab', 'ba', 'bb']);
    });

    it('exits 1 when alphabet is missing', () => {
        expect(run(['-l', '2']).status).toBe(1);
    });

    it('exits 1 when -a is passed without a value', () => {
        const { status, stdout } = run(['-a', '-l', '2']);
        expect(status).toBe(1);
        // Must NOT generate permutations of the literal "true".
        expect(stdout).not.toContain('tt');
    });

    it('exits 1 for a non-integer length', () => {
        expect(run(['-a', 'ab', '-l', 'abc']).status).toBe(1);
    });

    it('exits 1 for length below 1', () => {
        expect(run(['-a', 'ab', '-l', '0']).status).toBe(1);
    });

    it('accepts Infinity as length (endless wordlist)', async () => {
        const result = await runLikeHead(['-a', 'ab', '-l', 'Infinity'], 7);
        expect(result.stdout.split('\n')).toEqual(['a', 'b', 'aa', 'ab', 'ba', 'bb', 'aaa']);
        expect(result.code).toBe(0);
    }, 10_000);

    it('exits quickly with code 0 and no stack trace when the pipe is closed', async () => {
        const started = Date.now();
        const result = await runLikeHead(['-a', 'ab', '-l', '40'], 3);
        expect(result.stdout).toBe('a\nb\naa');
        expect(result.code).toBe(0);
        expect(result.signal).toBeNull();
        expect(result.stderr).toBe('');
        expect(Date.now() - started).toBeLessThan(5_000);
    }, 10_000);

    it('keeps memory flat when the consumer is slower than the generator', async () => {
        const result = await runWithSlowConsumer(['-a', 'ab', '-l', '20'], 32, 3_000);
        expect(result.stderr).not.toContain('heap out of memory');
        expect(result.code).toBe(0);
        expect(result.lines).toBe(2 ** 21 - 2);
    }, 30_000);

    it('prints the version', () => {
        const pkg = require('../package.json');
        expect(run(['--version']).stdout.trim()).toBe(pkg.version);
    });
});
