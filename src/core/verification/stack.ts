import type { RepoFile } from '../repo/index';

export interface GateCommand {
  id: string;
  label: string;
  command: string;
  kind: 'lint' | 'typecheck' | 'test' | 'build' | 'format';
  impactedOnly?: boolean;
}

export interface StackInfo {
  name: 'node' | 'python' | 'rust' | 'go' | 'flutter' | 'unknown';
  displayName: string;
  reasons: string[];
  gates: GateCommand[];
  testCommand?: GateCommand;
}

function has(files: Map<string, string>, path: string): boolean {
  return files.has(path);
}

function packageScripts(content?: string): Record<string, string> {
  if (!content) return {};
  try {
    const parsed = JSON.parse(content) as { scripts?: Record<string, string> };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

export function detectStack(files: RepoFile[]): StackInfo {
  const map = new Map(files.map((file) => [file.path, file.content]));
  const pkg = packageScripts(map.get('package.json'));
  const hasTs = Array.from(map.keys()).some((path) => path.endsWith('.ts'));
  const hasJs = Array.from(map.keys()).some((path) => /\.(js|jsx|mjs|cjs)$/.test(path));

  if (has(map, 'pubspec.yaml')) {
    return {
      name: 'flutter',
      displayName: 'Flutter / Dart',
      reasons: ['pubspec.yaml'],
      gates: [
        { id: 'dart-analyze', label: 'dart analyze', command: 'dart analyze', kind: 'lint' },
        { id: 'flutter-test', label: 'flutter test', command: 'flutter test', kind: 'test' },
      ],
      testCommand: { id: 'flutter-test', label: 'flutter test', command: 'flutter test', kind: 'test' },
    };
  }
  if (has(map, 'Cargo.toml')) {
    return {
      name: 'rust',
      displayName: 'Rust',
      reasons: ['Cargo.toml'],
      gates: [
        { id: 'cargo-clippy', label: 'cargo clippy', command: 'cargo clippy -- -D warnings', kind: 'lint' },
        { id: 'cargo-test', label: 'cargo test', command: 'cargo test', kind: 'test' },
      ],
      testCommand: { id: 'cargo-test', label: 'cargo test', command: 'cargo test', kind: 'test' },
    };
  }
  if (has(map, 'go.mod')) {
    return {
      name: 'go',
      displayName: 'Go',
      reasons: ['go.mod'],
      gates: [
        { id: 'go-vet', label: 'go vet', command: 'go vet ./...', kind: 'lint' },
        { id: 'go-test', label: 'go test', command: 'go test ./...', kind: 'test' },
      ],
      testCommand: { id: 'go-test', label: 'go test', command: 'go test ./...', kind: 'test' },
    };
  }
  if (has(map, 'pyproject.toml') || has(map, 'requirements.txt') || has(map, 'setup.py')) {
    return {
      name: 'python',
      displayName: 'Python',
      reasons: ['pyproject.toml/requirements.txt/setup.py'],
      gates: [
        { id: 'ruff', label: 'ruff check', command: 'ruff check .', kind: 'lint' },
        { id: 'mypy', label: 'mypy', command: 'mypy .', kind: 'typecheck' },
        { id: 'pytest', label: 'pytest', command: 'pytest -q', kind: 'test' },
      ],
      testCommand: { id: 'pytest', label: 'pytest', command: 'pytest -q', kind: 'test' },
    };
  }
  if (has(map, 'package.json') || hasTs || hasJs) {
    const gates: GateCommand[] = [];
    if (pkg.lint) gates.push({ id: 'lint', label: `npm run lint`, command: 'npm run lint', kind: 'lint' });
    else if (has(map, 'eslint.config.js') || has(map, '.eslintrc.json')) gates.push({ id: 'lint', label: 'eslint', command: 'npx eslint .', kind: 'lint' });
    if (pkg.typecheck) gates.push({ id: 'typecheck', label: 'npm run typecheck', command: 'npm run typecheck', kind: 'typecheck' });
    else if (has(map, 'tsconfig.json')) gates.push({ id: 'typecheck', label: 'tsc --noEmit', command: 'npx tsc --noEmit', kind: 'typecheck' });
    if (pkg.test) gates.push({ id: 'test', label: 'npm test', command: 'npm test', kind: 'test' });
    else if (has(map, 'vitest.config.ts') || has(map, 'vitest.config.js')) gates.push({ id: 'test', label: 'vitest run', command: 'npx vitest run', kind: 'test' });
    if (pkg.build) gates.push({ id: 'build', label: 'npm run build', command: 'npm run build', kind: 'build' });
    return {
      name: 'node',
      displayName: hasTs ? 'Node / TypeScript' : 'Node / JavaScript',
      reasons: ['package.json'],
      gates,
      ...(pkg.test ? { testCommand: { id: 'test', label: 'npm test', command: 'npm test', kind: 'test' as const } } : {}),
    };
  }
  return {
    name: 'unknown',
    displayName: 'Unknown stack',
    reasons: ['No supported manifest detected'],
    gates: [],
  };
}

export function impactedTestGate(stack: StackInfo, impactedTests: string[]): GateCommand | undefined {
  if (impactedTests.length === 0) return undefined;
  const quoted = impactedTests.map((test) => (/[\s"]/.test(test) ? `"${test.replace(/"/g, '\\"')}"` : test)).join(' ');
  switch (stack.name) {
    case 'node':
      return { id: 'impacted-tests', label: 'impacted tests', command: `npx vitest run ${quoted}`, kind: 'test', impactedOnly: true };
    case 'python':
      return { id: 'impacted-tests', label: 'impacted tests', command: `pytest -q ${quoted}`, kind: 'test', impactedOnly: true };
    case 'go':
      return { id: 'impacted-tests', label: 'impacted tests', command: `go test ${quoted}`, kind: 'test', impactedOnly: true };
    case 'rust':
      return { id: 'impacted-tests', label: 'impacted tests', command: `cargo test ${quoted}`, kind: 'test', impactedOnly: true };
    case 'flutter':
      return { id: 'impacted-tests', label: 'impacted tests', command: `flutter test ${quoted}`, kind: 'test', impactedOnly: true };
    default:
      return undefined;
  }
}
