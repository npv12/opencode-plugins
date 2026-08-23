/** @jsxImportSource @opentui/solid */
import type { TextRenderable } from "@opentui/core"
import { Plugin } from "@opencode-ai/plugin/tui"

type StreamSample = {
  at: number
  tokens: number
}

const STREAM_WINDOW_MS = 5_000
const LIVE_STALE_MS = 1_500
const SINGLE_SAMPLE_MS = 1_000

type MessageTiming = {
  sessionID: string
  requestStartAt: number
  firstResponseAt?: number
  firstTokenAt?: number
  lastTokenAt?: number
  lastToolCallAt?: number
}

type SessionAverage = {
  totalTokens: number
  totalDurationMs: number
  totalTtftMs: number
  messageCount: number
}

type TrackerState = {
  streamSamplesBySession: Record<string, StreamSample[]>
  messageTimingByID: Record<string, MessageTiming>
  sessionAverageByID: Record<string, SessionAverage>
}

const encoder = new TextEncoder()

function estimateStreamTokens(delta: string) {
  return Math.max(1, Math.ceil(encoder.encode(delta).length / 5))
}

function formatRate(value: number, label: "TPS" | "AVG") {
  if (!Number.isFinite(value) || value <= 0) return undefined
  if (value >= 100) return `${Math.round(value)}${label === "TPS" ? " TPS" : ""}`
  if (value >= 10) return `${value.toFixed(1)}${label === "TPS" ? " TPS" : ""}`
  return `${value.toFixed(2)}${label === "TPS" ? " TPS" : ""}`
}

function formatTtft(value: number) {
  if (!Number.isFinite(value) || value < 0) return undefined
  return `${value.toFixed(1)}s`
}

function activeDurationMs(samples: StreamSample[], tailAt?: number) {
  if (samples.length === 0) return 0
  if (samples.length === 1) {
    const tailDuration = tailAt ? Math.max(0, tailAt - samples[0].at) : SINGLE_SAMPLE_MS
    return Math.min(Math.max(tailDuration, 250), SINGLE_SAMPLE_MS)
  }

  let duration = 0
  for (let i = 1; i < samples.length; i++) {
    duration += Math.max(0, samples[i].at - samples[i - 1].at)
  }

  if (tailAt) {
    duration += Math.max(0, tailAt - samples[samples.length - 1].at)
  }

  return Math.max(duration, SINGLE_SAMPLE_MS)
}

function sessionTtft(tracker: TrackerState, sessionID: string) {
  const totals = tracker.sessionAverageByID[sessionID]
  if (!totals || totals.messageCount <= 0 || totals.totalTtftMs < 0) return undefined
  return formatTtft(totals.totalTtftMs / totals.messageCount / 1000)
}

function liveTps(context: Plugin.Context, tracker: TrackerState, sessionID: string) {
  if (context.data.session.status(sessionID) === "idle") return undefined
  const samples = tracker.streamSamplesBySession[sessionID] ?? []
  if (samples.length === 0) return undefined
  const now = Date.now()
  const relevant = samples.filter((sample) => now - sample.at <= STREAM_WINDOW_MS)
  if (relevant.length === 0) return undefined
  const lastSample = relevant[relevant.length - 1]
  if (!lastSample || now - lastSample.at > LIVE_STALE_MS) return undefined
  const total = relevant.reduce((sum, sample) => sum + sample.tokens, 0)
  const durationSeconds = activeDurationMs(relevant, now) / 1000
  if (durationSeconds <= 0) return undefined
  return formatRate(total / durationSeconds, "TPS")
}

function statusText(context: Plugin.Context, tracker: TrackerState, sessionID: string | undefined) {
  if (!sessionID) return ""
  const live = liveTps(context, tracker, sessionID) ?? "-"
  const ttft = sessionTtft(tracker, sessionID) ?? "-"
  return `TPS ${live} | TTFT ${ttft}`
}

export default {
  id: "npv12/opencode-tps",
  setup(context) {
    const tracker: TrackerState = {
      streamSamplesBySession: {},
      messageTimingByID: {},
      sessionAverageByID: {},
    }
    const ttftCountedByMessageID = new Set<string>()
    const executionStartBySession: Record<string, number> = {}
    let activeNode: TextRenderable | undefined
    let activeSessionID: () => string | undefined = () => undefined

    const bump = () => {
      if (!activeNode) return
      activeNode.content = statusText(context, tracker, activeSessionID())
      context.renderer.requestRender()
    }

    const pruneSamples = (now = Date.now()) => {
      let changed = false

      for (const [sessionID, samples] of Object.entries(tracker.streamSamplesBySession)) {
        const next = samples.filter((sample) => now - sample.at <= STREAM_WINDOW_MS)
        if (next.length !== samples.length) {
          changed = true
          if (next.length > 0) tracker.streamSamplesBySession[sessionID] = next
          else delete tracker.streamSamplesBySession[sessionID]
        }
      }

      if (changed) bump()
    }

    const clearLiveSamples = (sessionID: string) => {
      if (!tracker.streamSamplesBySession[sessionID]?.length) return
      delete tracker.streamSamplesBySession[sessionID]
      bump()
    }

    const appendSample = (sessionID: string, messageID: string, sample: StreamSample) => {
      const now = sample.at
      tracker.streamSamplesBySession[sessionID] = [
        ...(tracker.streamSamplesBySession[sessionID] ?? []).filter((item) => now - item.at <= STREAM_WINDOW_MS),
        sample,
      ]
      const timing = tracker.messageTimingByID[messageID]
      if (timing) {
        tracker.messageTimingByID[messageID] = timing.firstTokenAt
          ? { ...timing, lastTokenAt: now }
          : {
              ...timing,
              firstResponseAt: timing.firstResponseAt ?? now,
              firstTokenAt: now,
              lastTokenAt: now,
            }
      }
      bump()
    }

    const onTextDelta = context.data.on("session.text.delta", (evt) => {
      appendSample(evt.data.sessionID, evt.data.assistantMessageID, {
        at: evt.created,
        tokens: estimateStreamTokens(evt.data.delta),
      })
    })

    const onReasoningDelta = context.data.on("session.reasoning.delta", (evt) => {
      appendSample(evt.data.sessionID, evt.data.assistantMessageID, {
        at: evt.created,
        tokens: estimateStreamTokens(evt.data.delta),
      })
    })

    const onExecutionStarted = context.data.on("session.execution.started", (evt) => {
      executionStartBySession[evt.data.sessionID] = evt.created
    })

    const onStepStarted = context.data.on("session.step.started", (evt) => {
      const executionStartAt = executionStartBySession[evt.data.sessionID]
      delete executionStartBySession[evt.data.sessionID]
      tracker.messageTimingByID[evt.data.assistantMessageID] = {
        sessionID: evt.data.sessionID,
        requestStartAt: executionStartAt ?? evt.created,
      }
      bump()
    })

    const onStepEnded = context.data.on("session.step.ended", (evt) => {
      const sessionID = evt.data.sessionID
      const messageID = evt.data.assistantMessageID
      const timing = tracker.messageTimingByID[messageID]
      if (timing?.sessionID === sessionID && typeof timing.firstResponseAt === "number") {
        const totalTokens = evt.data.tokens.output + evt.data.tokens.reasoning
        const endAt = evt.data.finish === "tool-calls" ? timing.lastToolCallAt : evt.created
        const durationMs = typeof endAt === "number" ? Math.max(endAt - timing.firstResponseAt, 1) : undefined
        const ttftMs = Math.max(timing.firstResponseAt - timing.requestStartAt, 0)
        const firstStep = !ttftCountedByMessageID.has(messageID)
        if (totalTokens > 0 && durationMs) {
          const totals = tracker.sessionAverageByID[sessionID] ?? {
            totalTokens: 0,
            totalDurationMs: 0,
            totalTtftMs: 0,
            messageCount: 0,
          }
          tracker.sessionAverageByID[sessionID] = {
            totalTokens: totals.totalTokens + totalTokens,
            totalDurationMs: totals.totalDurationMs + durationMs,
            totalTtftMs: totals.totalTtftMs + (firstStep ? ttftMs : 0),
            messageCount: totals.messageCount + (firstStep ? 1 : 0),
          }
          ttftCountedByMessageID.add(messageID)
        }
      }
      delete tracker.messageTimingByID[messageID]
      pruneSamples(evt.created)
      bump()
    })

    const onToolCalled = context.data.on("session.tool.called", (evt) => {
      clearLiveSamples(evt.data.sessionID)
      const timing = tracker.messageTimingByID[evt.data.assistantMessageID]
      if (!timing) return
      tracker.messageTimingByID[evt.data.assistantMessageID] = {
        ...timing,
        firstResponseAt: timing.firstResponseAt ?? evt.created,
        lastToolCallAt: evt.created,
      }
      bump()
    })

    const onToolSuccess = context.data.on("session.tool.success", (evt) => {
      clearLiveSamples(evt.data.sessionID)
    })

    const onToolFailed = context.data.on("session.tool.failed", (evt) => {
      clearLiveSamples(evt.data.sessionID)
    })

    const timer = setInterval(() => {
      pruneSamples()
      bump()
    }, 1000)

    const dispose = context.ui.slot({
      append: "prompt.footer",
      render: (props) => (
        <text
          ref={(ref: TextRenderable) => {
            activeNode = ref
            activeSessionID = () => props.sessionID
            bump()
          }}
          fg={context.theme.text.subdued}
        >
          {statusText(context, tracker, props.sessionID)}
        </text>
      ),
    })

    return () => {
      onTextDelta()
      onReasoningDelta()
      onExecutionStarted()
      onStepStarted()
      onStepEnded()
      onToolCalled()
      onToolSuccess()
      onToolFailed()
      clearInterval(timer)
      dispose()
    }
  },
} satisfies Plugin.Definition
