import { expect, test } from 'bun:test';
import { codeBlock } from './secret-reply';

test('code blocks safely isolate values containing backticks', () => {
	expect(codeBlock('ordinary value')).toBe('```\nordinary value\n```');
	expect(codeBlock('one ``` fence')).toBe('````\none ``` fence\n````');
});
