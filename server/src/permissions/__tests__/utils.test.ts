import {
	afterEach,
	beforeEach,
	describe,
	expect,
	jest,
	test
} from '@jest/globals';

import { isWithinLast24Hours } from '../utils';

describe('isWithinLast24Hours', () => {
	beforeEach(() => {
		jest.useFakeTimers();
		jest.setSystemTime(new Date('2026-12-11T19:00:00Z'));
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	test('starts exactly 24 hours ago and has no upper bound', () => {
		const result = isWithinLast24Hours('createdAt', 'America/Los_Angeles');
		expect(result.createdAt.$gte.toISOString()).toBe(
			'2026-12-10T19:00:00.000Z'
		);
		expect(Object.keys(result.createdAt)).toEqual(['$gte']);
	});

	test('does not depend on the time zone', () => {
		expect(isWithinLast24Hours('createdAt', 'UTC')).toEqual(
			isWithinLast24Hours('createdAt', 'America/Los_Angeles')
		);
	});

	test('uses the given field name', () => {
		expect(Object.keys(isWithinLast24Hours('updatedAt'))).toEqual([
			'updatedAt'
		]);
	});
});
