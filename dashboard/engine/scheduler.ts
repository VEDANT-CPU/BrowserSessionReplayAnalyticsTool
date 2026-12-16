import type { SessionEvent } from './types.js'

interface TimestampedEvent {
	event: SessionEvent
	index: number
}

/**
 * Schedules normalized replay events against a monotonic real-time clock.
 * Replay time is always derived from the two playback anchors; it never
 * advances by an assumed animation-frame duration.
 */
export class Scheduler {
	private events: SessionEvent[]
	private onEvent: ((event: SessionEvent) => void) | null
	private nextEventIndex = 0
	private currentTime = 0
	private playbackSpeed = 1
	private playing = false
	private playbackStartTime: number | null = null
	private replayStartTime: number | null = null
	private animationFrameId: number | null = null
	private destroyed = false
	private dispatching = false
	private playbackGeneration = 0
	private cursorGeneration = 0
	private readonly duration: number

	constructor(
		events: readonly SessionEvent[],
		onEvent: (event: SessionEvent) => void,
	) {
		if (!Array.isArray(events)) {
			throw new TypeError('Scheduler events must be an array')
		}
		if (typeof onEvent !== 'function') {
			throw new TypeError('Scheduler requires an event callback')
		}

		const timestampedEvents: TimestampedEvent[] = events.map(
			(event, index) => {
				if (!Number.isFinite(event.timestamp)) {
					throw new Error(
						`Replay event at index ${index} has an invalid timestamp`,
					)
				}
				return { event, index }
			},
		)

		timestampedEvents.sort((left, right) => {
			if (left.event.timestamp < right.event.timestamp) return -1
			if (left.event.timestamp > right.event.timestamp) return 1
			return left.index - right.index
		})

		this.events = timestampedEvents.map(({ event }) => event)
		this.onEvent = onEvent
		this.duration = Math.max(0, this.events.at(-1)?.timestamp ?? 0)
	}

	play(): void {
		this.ensureNotDestroyed()
		if (this.playing || this.isComplete()) return

		const now = performance.now()
		this.playbackStartTime = now
		this.replayStartTime = this.currentTime
		this.playing = true
		const generation = ++this.playbackGeneration
		this.scheduleFrame(generation)
	}

	pause(): void {
		this.ensureNotDestroyed()
		if (!this.playing) return

		this.currentTime = this.calculateCurrentTime(performance.now())
		const generation = this.playbackGeneration
		this.dispatchDueEvents(generation)

		if (this.destroyed || !this.playing || generation !== this.playbackGeneration) {
			return
		}

		if (this.isComplete()) {
			this.completePlayback()
			return
		}

		this.stopPlayback()
	}

	setSpeed(speed: number): void {
		this.ensureNotDestroyed()
		if (!Number.isFinite(speed) || speed <= 0) {
			throw new RangeError('Playback speed must be a finite positive number')
		}
		if (speed === this.playbackSpeed) return

		if (this.playing) {
			const now = performance.now()
			this.currentTime = this.calculateCurrentTime(now)
			const generation = this.playbackGeneration
			this.dispatchDueEvents(generation)
			if (this.destroyed) return

			this.playbackSpeed = speed
			if (this.playing && generation === this.playbackGeneration) {
				this.playbackStartTime = now
				this.replayStartTime = this.currentTime
			}
			return
		}

		this.playbackSpeed = speed
	}

	getCurrentTime(): number {
		if (this.playing) {
			return this.calculateCurrentTime(performance.now())
		}
		return this.currentTime
	}

	getDuration(): number {
		return this.duration
	}

	isPlaying(): boolean {
		return this.playing
	}

	seek(time: number): void {
		this.ensureNotDestroyed()
		if (!Number.isFinite(time)) {
			throw new RangeError('Seek time must be finite')
		}

		this.stopPlayback()
		this.currentTime = Math.min(this.duration, Math.max(0, time))
		this.nextEventIndex = this.findNextEventIndex(this.currentTime)
		this.cursorGeneration++
	}

	reset(): void {
		this.ensureNotDestroyed()
		this.stopPlayback()
		this.currentTime = 0
		this.nextEventIndex = 0
		this.cursorGeneration++
	}

	destroy(): void {
		if (this.destroyed) return

		this.stopPlayback()
		this.events = []
		this.onEvent = null
		this.destroyed = true
		this.cursorGeneration++
	}

	private scheduleFrame(generation: number): void {
		if (!this.playing || this.destroyed || this.animationFrameId !== null) return

		this.animationFrameId = requestAnimationFrame(() => {
			this.animationFrameId = null
			this.onAnimationFrame(generation)
		})
	}

	private onAnimationFrame(generation: number): void {
		if (
			!this.playing ||
			this.destroyed ||
			generation !== this.playbackGeneration
		) {
			return
		}

		this.currentTime = this.calculateCurrentTime(performance.now())
		this.dispatchDueEvents(generation)

		if (
			!this.playing ||
			this.destroyed ||
			generation !== this.playbackGeneration
		) {
			return
		}

		if (this.isComplete()) {
			this.completePlayback()
			return
		}

		this.scheduleFrame(generation)
	}

	private dispatchDueEvents(generation: number): void {
		if (this.dispatching) return

		this.dispatching = true
		try {
			while (
				this.playing &&
				!this.destroyed &&
				generation === this.playbackGeneration &&
				this.nextEventIndex < this.events.length
			) {
				const event = this.events[this.nextEventIndex]
				if (!event || event.timestamp > this.currentTime) break

				const index = this.nextEventIndex
				const cursorGeneration = this.cursorGeneration
				const callback = this.onEvent
				if (!callback) return

				callback(event)
				if (
					cursorGeneration === this.cursorGeneration &&
					this.nextEventIndex === index
				) {
					this.nextEventIndex++
				}
			}
		} catch (error) {
			this.stopPlayback()
			throw error
		} finally {
			this.dispatching = false
		}
	}

	private calculateCurrentTime(now: number): number {
		if (this.playbackStartTime === null || this.replayStartTime === null) {
			return this.currentTime
		}

		const elapsed = Math.max(0, now - this.playbackStartTime)
		return Math.min(
			this.duration,
			this.replayStartTime + elapsed * this.playbackSpeed,
		)
	}

	private findNextEventIndex(time: number): number {
		let low = 0
		let high = this.events.length

		while (low < high) {
			const middle = low + Math.floor((high - low) / 2)
			const event = this.events[middle]
			if (event && event.timestamp <= time) {
				low = middle + 1
			} else {
				high = middle
			}
		}

		return low
	}

	private isComplete(): boolean {
		return (
			this.nextEventIndex >= this.events.length &&
			this.currentTime >= this.duration
		)
	}

	private stopPlayback(): void {
		this.playing = false
		this.playbackGeneration++
		this.playbackStartTime = null
		this.replayStartTime = null
		if (this.animationFrameId !== null) {
			cancelAnimationFrame(this.animationFrameId)
			this.animationFrameId = null
		}
	}

	private completePlayback(): void {
		this.currentTime = this.duration
		this.stopPlayback()
	}

	private ensureNotDestroyed(): void {
		if (this.destroyed) {
			throw new Error('Scheduler has been destroyed')
		}
	}
}