import { Awaitable, Context, Fragment, Schema, Service, Session } from 'koishi'

const DEFAULT_DELAY = 60

declare module 'koishi' {
  interface Context {
    recall: MessageRecallService
  }
}

export interface RecallOptions {
  enabled?: boolean
  delay?: number
  autoReply?: boolean
}

export interface Config extends RecallOptions {
  logLevel?: 'debug' | 'info'
  actions?: Record<string, RecallOptions>
}

export const Config: Schema<Config> = Schema.object({
  enabled: Schema.boolean().default(true).description('是否启用消息撤回。'),
  delay: Schema.number().default(DEFAULT_DELAY).description('撤回延迟（秒）。'),
  autoReply: Schema.boolean().default(true).description('当命令返回文本时，是否自动发送并接入撤回。'),
  logLevel: Schema.union([
    Schema.const('debug').description('调试日志（包含 send result / schedule delete）'),
    Schema.const('info').description('仅记录关键步骤')
  ]).role('radio').default('info').description('日志详细程度。'),
  actions: Schema.dict(Schema.object({
    enabled: Schema.boolean().description('是否启用该动作的撤回。'),
    delay: Schema.number().description('覆盖该动作的撤回延迟（秒）。'),
    autoReply: Schema.boolean().description('是否自动发送该动作的返回值。')
  })).description('按动作键覆盖默认设置。')
})

interface ResolvedOptions {
  enabled: boolean
  delay: number
  autoReply: boolean
  logLevel: 'debug' | 'info'
}

export type RecallWrapHandler<T extends any[] = any[]> = (...args: T) => Awaitable<Fragment | void>

export class MessageRecallService extends Service {
  private logInstance

  constructor(ctx: Context, public readonly config: Config) {
    super(ctx, 'recall', true)
    this.logInstance = ctx.logger('message-recall')
  }

  wrap<T extends any[]>(actionKey: string, handler: RecallWrapHandler<T>, options?: RecallOptions) {
    return async (...args: T) => {
      const session = this.extractSession(args)
      if (!session) return handler(...args)

      const resolved = this.resolveOptions(actionKey, options)
      if (!resolved.enabled) {
        return handler(...args)
      }

      const { restore, send } = this.patchSession(session, actionKey, resolved)

      try {
        const result = await handler(...args)
        if (resolved.autoReply && result != null) {
          await send(result as Fragment)
          return
        }
        return result
      } finally {
        restore()
      }
    }
  }

  async withSession<T>(session: Session, actionKey: string, callback: (send: Session['send']) => Awaitable<T>, options?: RecallOptions) {
    const resolved = this.resolveOptions(actionKey, options)
    if (!resolved.enabled) {
      return callback(session.send.bind(session))
    }
    const { restore, send } = this.patchSession(session, actionKey, resolved)
    try {
      return await callback(send)
    } finally {
      restore()
    }
  }

  async send(session: Session, actionKey: string, fragment: Fragment, options?: RecallOptions) {
    const resolved = this.resolveOptions(actionKey, options)
    const sender = this.createSender(session, actionKey, resolved)
    return sender(fragment)
  }

  createSender(session: Session, actionKey?: string, options?: RecallOptions) {
    const resolved = this.resolveOptions(actionKey, options)
    const original = session.send.bind(session)
    if (!resolved.enabled) {
      return original
    }
    return this.createRecallSend(session, original, actionKey, resolved)
  }

  private patchSession(session: Session, actionKey: string | undefined, resolved: ResolvedOptions) {
    const original = session.send.bind(session)
    const recallSend = this.createRecallSend(session, original, actionKey, resolved)
    session.send = recallSend
    return {
      send: recallSend,
      restore: () => {
        session.send = original
      }
    }
  }

  private createRecallSend(session: Session, baseSend: Session['send'], actionKey: string | undefined, resolved: ResolvedOptions) {
    return async (...args: Parameters<Session['send']>) => {
      const result = await baseSend(...args)
      this.log(resolved, 'send result', actionKey, { hasResult: Boolean(result) })
      this.scheduleRecall(session, actionKey, result, resolved)
      return result
    }
  }

  private scheduleRecall(session: Session, actionKey: string | undefined, sendResult: Awaited<ReturnType<Session['send']>>, options: ResolvedOptions) {
    if (!sendResult) {
      this.log(options, 'no message id', actionKey)
      return
    }
    const channelId = session.channelId
    if (!channelId) {
      this.log(options, 'missing channel id', actionKey)
      return
    }
    const ids = Array.isArray(sendResult) ? sendResult : [sendResult]
    for (const id of ids) {
      if (!id) continue
      this.log(options, 'schedule delete', actionKey, { messageId: id, delay: options.delay * 1000 })
      this.ctx.setTimeout(() => {
        session.bot?.deleteMessage(channelId, id)
          .then(() => this.log(options, 'delete success', actionKey, { messageId: id }))
          .catch((error) => {
            this.logInstance.warn(`撤回消息失败: ${error.message}`, { actionKey, messageId: id })
          })
      }, options.delay * 1000)
    }
  }

  private resolveOptions(actionKey?: string, local?: RecallOptions): ResolvedOptions {
    const actionOverride = actionKey ? this.config.actions?.[actionKey] : undefined
    return {
      enabled: local?.enabled ?? actionOverride?.enabled ?? this.config.enabled ?? true,
      delay: local?.delay ?? actionOverride?.delay ?? this.config.delay ?? DEFAULT_DELAY,
      autoReply: local?.autoReply ?? actionOverride?.autoReply ?? this.config.autoReply ?? true,
      logLevel: this.config.logLevel ?? 'info'
    }
  }

  private extractSession(args: any[]): Session | undefined {
    const first = args[0]
    if (!first) return
    if (this.looksLikeSession(first)) return first as Session
    if (first && typeof first === 'object' && 'session' in first) {
      return first.session as Session
    }
    return
  }

  private looksLikeSession(payload: unknown): payload is Session {
    return Boolean(payload && typeof payload === 'object' && 'send' in payload && 'bot' in payload)
  }

  private log(options: ResolvedOptions, message: string, actionKey?: string, meta?: Record<string, unknown>) {
    if (options.logLevel === 'debug') {
      this.logInstance.debug(`[recall] ${message}`, { actionKey, ...meta })
    } else if (message === 'delete success' || message === 'schedule delete') {
      this.logInstance.info(`[recall] ${message}`, { actionKey, ...meta })
    }
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.plugin(MessageRecallService, config)
}
