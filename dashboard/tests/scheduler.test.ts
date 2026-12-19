import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Scheduler } from '../engine/scheduler.js'
import type { SessionEvent } from '../engine/types.js'

type FrameCallback = (timestamp: number) => void

const createEvent = (id: string, timestamp: number): SessionEvent => ({
	type: 'test',
	timestamp,
	payload: { id },
})

describe('Scheduler', () => {
	let simulatedTime: number
	let nextFrameId: number
	let frames: Map<number, FrameCallback>
	let schedulers: Scheduler[]

	const createScheduler = (
		events: readonly SessionEvent[],
		onEvent: (event: SessionEvent) => void = vi.fn(),
	): Scheduler => {
		const scheduler = new Scheduler(events, onEvent)
		schedulers.push(scheduler)
		return scheduler
	}

	const advanceTime = (milliseconds: number): void => {
		simulatedTime += milliseconds
	}

	const pendingFrameCount = (): number => frames.size

	const runFrame = (): void => {
		const queuedFrames = Array.from(frames.entries())
		for (const [id] of queuedFrames) {
			frames.delete(id)
		}

		for (const [, callback] of queuedFrames) {
			expect(callback).toBeTypeOf('function')
			const frameTimestamp = simulatedTime
			expect(frameTimestamp).toBe(performance.now())
			callback(frameTimestamp)
		}
	}

	beforeEach(() => {
		simulatedTime = 0
		nextFrameId = 1
		frames = new Map()
		schedulers = []

		vi.spyOn(performance, 'now').mockImplementation(() => simulatedTime)
		vi.stubGlobal('requestAnimationFrame', (callback: FrameCallback) => {
			const id = nextFrameId++
			frames.set(id, callback)
			return id
		})
		vi.stubGlobal('cancelAnimationFrame', (id: number) => {
			frames.delete(id)
		})
	})

	afterEach(() => {
		for (const scheduler of schedulers) {
			scheduler.destroy()
		}
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	it('dispatches events only when due and in chronological order', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 100),
				createEvent('second', 200),
				createEvent('third', 300),
			],
			(event) => received.push(event),
		)

		scheduler.play()
		advanceTime(99)
		runFrame()
		expect(received).toEqual([])

		advanceTime(1)
		runFrame()
		expect(received).toEqual([createEvent('first', 100)])

		advanceTime(100)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
		])

		advanceTime(100)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
			createEvent('third', 300),
		])
		expect(scheduler.isPlaying()).toBe(false)
	})

	it('plays events at twice the speed in half the real time', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[createEvent('first', 100), createEvent('second', 200)],
			(event) => received.push(event),
		)
		scheduler.setSpeed(2)
		scheduler.play()

		advanceTime(49)
		runFrame()
		expect(received).toEqual([])

		advanceTime(1)
		runFrame()
		expect(received).toEqual([createEvent('first', 100)])

		advanceTime(50)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
		])
		expect(scheduler.getCurrentTime()).toBe(200)
	})

	it('holds replay time while paused and resumes without skipping or duplicating events', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 100),
				createEvent('second', 200),
				createEvent('third', 300),
			],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(100)
		runFrame()
		scheduler.pause()

		const pausedTime = scheduler.getCurrentTime()
		expect(pausedTime).toBe(100)
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)

		advanceTime(5000)
		expect(scheduler.getCurrentTime()).toBe(pausedTime)

		scheduler.play()
		advanceTime(100)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
		])
	})

	it('changes speed without a time jump and uses the new speed afterward', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 100),
				createEvent('second', 200),
				createEvent('third', 400),
			],
			(event) => received.push(event),
		)
		scheduler.play()

		advanceTime(100)
		scheduler.setSpeed(2)
		expect(scheduler.getCurrentTime()).toBe(100)
		expect(received).toEqual([createEvent('first', 100)])

		advanceTime(49)
		expect(scheduler.getCurrentTime()).toBe(198)
		runFrame()
		expect(received).toEqual([createEvent('first', 100)])

		advanceTime(1)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
		])

		advanceTime(100)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('second', 200),
			createEvent('third', 400),
		])
	})

	it('pauses and positions the cursor after the requested time when seeking', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 100),
				createEvent('second', 200),
				createEvent('third', 300),
			],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(250)
		scheduler.seek(200)
		expect(scheduler.isPlaying()).toBe(false)
		expect(scheduler.getCurrentTime()).toBe(200)
		expect(pendingFrameCount()).toBe(0)

		scheduler.play()
		runFrame()
		expect(received).toEqual([])
		advanceTime(100)
		runFrame()
		expect(received).toEqual([createEvent('third', 300)])

		scheduler.seek(50)
		expect(scheduler.isPlaying()).toBe(false)
		expect(scheduler.getCurrentTime()).toBe(50)
		scheduler.play()
		advanceTime(50)
		runFrame()
		expect(received).toEqual([
			createEvent('third', 300),
			createEvent('first', 100),
		])

		scheduler.seek(-10)
		expect(scheduler.getCurrentTime()).toBe(0)
		scheduler.seek(1000)
		expect(scheduler.getCurrentTime()).toBe(300)
		expect(scheduler.isPlaying()).toBe(false)
	})

	it('preserves original order for events with identical timestamps', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('later-first', 10),
				createEvent('later-second', 10),
				createEvent('earlier', 5),
			],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(10)
		runFrame()

		expect(received).toEqual([
			createEvent('earlier', 5),
			createEvent('later-first', 10),
			createEvent('later-second', 10),
		])
	})

	it('dispatches every event due by a delayed frame in order', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 10),
				createEvent('second', 20),
				createEvent('third', 30),
				createEvent('not-yet-due', 40),
			],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(35)
		runFrame()

		expect(received).toEqual([
			createEvent('first', 10),
			createEvent('second', 20),
			createEvent('third', 30),
		])
	})

	it('keeps only one active animation loop across repeated play calls', () => {
		const scheduler = createScheduler([createEvent('first', 1000)])
		scheduler.play()
		scheduler.play()
		scheduler.play()
		expect(pendingFrameCount()).toBe(1)

		advanceTime(1)
		runFrame()
		expect(pendingFrameCount()).toBe(1)

		scheduler.play()
		expect(pendingFrameCount()).toBe(1)
	})

	it('does not schedule frames for an empty event list', () => {
		const scheduler = createScheduler([])

		expect(() => scheduler.play()).not.toThrow()
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)
		advanceTime(10000)
		runFrame()
		expect(pendingFrameCount()).toBe(0)
	})

	it('cancels playback on destruction and rejects later playback operations', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[createEvent('first', 10), createEvent('second', 20)],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(10)
		runFrame()
		expect(received).toEqual([createEvent('first', 10)])
		expect(pendingFrameCount()).toBe(1)

		scheduler.destroy()
		scheduler.destroy()
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)
		advanceTime(100)
		runFrame()
		expect(received).toEqual([createEvent('first', 10)])

		expect(() => scheduler.play()).toThrow(/destroyed/)
		expect(() => scheduler.pause()).toThrow(/destroyed/)
		expect(() => scheduler.seek(0)).toThrow(/destroyed/)
		expect(() => scheduler.reset()).toThrow(/destroyed/)
		expect(() => scheduler.setSpeed(2)).toThrow(/destroyed/)
	})

	it('resets playback and cursor while preserving the configured speed', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[
				createEvent('first', 100),
				createEvent('second', 200),
				createEvent('third', 300),
			],
			(event) => received.push(event),
		)
		scheduler.setSpeed(2)
		scheduler.play()
		advanceTime(50)
		runFrame()
		expect(received).toEqual([createEvent('first', 100)])

		scheduler.reset()
		expect(scheduler.isPlaying()).toBe(false)
		expect(scheduler.getCurrentTime()).toBe(0)
		expect(pendingFrameCount()).toBe(0)

		scheduler.play()
		advanceTime(50)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 100),
			createEvent('first', 100),
		])
	})

	it('stops at completion and does not restart when play is called again', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[createEvent('first', 10), createEvent('second', 20)],
			(event) => received.push(event),
		)
		scheduler.play()
		advanceTime(20)
		runFrame()
		expect(received).toEqual([
			createEvent('first', 10),
			createEvent('second', 20),
		])
		expect(scheduler.getCurrentTime()).toBe(20)
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)

		scheduler.play()
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)
		expect(received).toHaveLength(2)
	})

	it('dispatches timestamp-zero events, including a zero-only session', () => {
		const received: SessionEvent[] = []
		const scheduler = createScheduler(
			[createEvent('zero', 0), createEvent('later', 10)],
			(event) => received.push(event),
		)
		scheduler.play()
		expect(received).toEqual([])
		runFrame()
		expect(received).toEqual([createEvent('zero', 0)])

		const zeroOnlyReceived: SessionEvent[] = []
		const zeroOnlyScheduler = createScheduler(
			[createEvent('only-zero', 0)],
			(event) => zeroOnlyReceived.push(event),
		)
		zeroOnlyScheduler.play()
		expect(pendingFrameCount()).toBe(2)
		runFrame()
		expect(zeroOnlyReceived).toEqual([createEvent('only-zero', 0)])
		expect(zeroOnlyScheduler.isPlaying()).toBe(false)
	})

	it('rejects invalid speeds and non-finite seek times', () => {
		const scheduler = createScheduler([createEvent('first', 100)])

		for (const speed of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => scheduler.setSpeed(speed)).toThrow(RangeError)
		}
		for (const time of [
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
		]) {
			expect(() => scheduler.seek(time)).toThrow(RangeError)
		}
		expect(scheduler.getCurrentTime()).toBe(0)
		expect(scheduler.isPlaying()).toBe(false)
	})

	it('stops dispatching after a callback pauses and resumes at the next event', () => {
		const received: SessionEvent[] = []
		let scheduler: Scheduler
		scheduler = createScheduler(
			[
				createEvent('first', 10),
				createEvent('second', 20),
				createEvent('third', 30),
			],
			(event) => {
				received.push(event)
				if (event.timestamp === 10) {
					scheduler.pause()
				}
			},
		)
		scheduler.play()
		advanceTime(30)
		runFrame()
		expect(received).toEqual([createEvent('first', 10)])
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)

		scheduler.play()
		runFrame()
		expect(received).toEqual([
			createEvent('first', 10),
			createEvent('second', 20),
			createEvent('third', 30),
		])
	})

	it('stops dispatching when a callback destroys the scheduler', () => {
		const received: SessionEvent[] = []
		let scheduler: Scheduler
		scheduler = createScheduler(
			[createEvent('first', 10), createEvent('second', 20)],
			(event) => {
				received.push(event)
				scheduler.destroy()
			},
		)
		scheduler.play()
		advanceTime(20)
		runFrame()

		expect(received).toEqual([createEvent('first', 10)])
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)
	})

	it('surfaces callback errors and stops playback', () => {
		const callbackError = new Error('callback failed')
		const scheduler = createScheduler(
			[createEvent('first', 10), createEvent('second', 20)],
			() => {
				throw callbackError
			},
		)
		scheduler.play()
		advanceTime(10)

		expect(() => runFrame()).toThrow(callbackError)
		expect(scheduler.isPlaying()).toBe(false)
		expect(pendingFrameCount()).toBe(0)
	})

	it('does not mutate the input and stably sorts unsorted events', () => {
		const input = [
			createEvent('late-first', 20),
			createEvent('early', 10),
			createEvent('late-second', 20),
		]
		const originalOrder = [...input]
		const received: SessionEvent[] = []
		const scheduler = createScheduler(input, (event) => received.push(event))

		expect(input).toEqual(originalOrder)
		scheduler.play()
		advanceTime(20)
		runFrame()
		expect(received).toEqual([
			createEvent('early', 10),
			createEvent('late-first', 20),
			createEvent('late-second', 20),
		])
	})

	it('rejects events with non-finite timestamps', () => {
		for (const timestamp of [
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
		]) {
			expect(() => new Scheduler([createEvent('invalid', timestamp)], vi.fn()))
				.toThrow(/invalid timestamp/)
		}
	})
})
