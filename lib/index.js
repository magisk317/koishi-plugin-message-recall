"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessageRecallService = exports.Config = void 0;
exports.apply = apply;
const koishi_1 = require("koishi");
const DEFAULT_DELAY = 60;
exports.Config = koishi_1.Schema.object({
    enabled: koishi_1.Schema.boolean().default(true).description('是否启用消息撤回。'),
    delay: koishi_1.Schema.number().default(DEFAULT_DELAY).description('撤回延迟（秒）。'),
    autoReply: koishi_1.Schema.boolean().default(true).description('当命令返回文本时，是否自动发送并接入撤回。'),
    logLevel: koishi_1.Schema.union([
        koishi_1.Schema.const('debug').description('调试日志（包含 send result / schedule delete）'),
        koishi_1.Schema.const('info').description('仅记录关键步骤')
    ]).role('radio').default('info').description('日志详细程度。'),
    actions: koishi_1.Schema.dict(koishi_1.Schema.object({
        enabled: koishi_1.Schema.boolean().description('是否启用该动作的撤回。'),
        delay: koishi_1.Schema.number().description('覆盖该动作的撤回延迟（秒）。'),
        autoReply: koishi_1.Schema.boolean().description('是否自动发送该动作的返回值。')
    })).description('按动作键覆盖默认设置。')
});
class MessageRecallService extends koishi_1.Service {
    constructor(ctx, config) {
        super(ctx, 'recall', true);
        this.config = config;
        this.logInstance = ctx.logger('message-recall');
    }
    wrap(actionKey, handler, options) {
        return async (...args) => {
            const session = this.extractSession(args);
            if (!session)
                return handler(...args);
            const resolved = this.resolveOptions(actionKey, options);
            if (!resolved.enabled) {
                return handler(...args);
            }
            const { restore, send } = this.patchSession(session, actionKey, resolved);
            try {
                const result = await handler(...args);
                if (resolved.autoReply && result != null) {
                    await send(result);
                    return;
                }
                return result;
            }
            finally {
                restore();
            }
        };
    }
    async withSession(session, actionKey, callback, options) {
        const resolved = this.resolveOptions(actionKey, options);
        if (!resolved.enabled) {
            return callback(session.send.bind(session));
        }
        const { restore, send } = this.patchSession(session, actionKey, resolved);
        try {
            return await callback(send);
        }
        finally {
            restore();
        }
    }
    async send(session, actionKey, fragment, options) {
        const resolved = this.resolveOptions(actionKey, options);
        const sender = this.createSender(session, actionKey, resolved);
        return sender(fragment);
    }
    createSender(session, actionKey, options) {
        const resolved = this.resolveOptions(actionKey, options);
        const original = session.send.bind(session);
        if (!resolved.enabled) {
            return original;
        }
        return this.createRecallSend(session, original, actionKey, resolved);
    }
    patchSession(session, actionKey, resolved) {
        const original = session.send.bind(session);
        const recallSend = this.createRecallSend(session, original, actionKey, resolved);
        session.send = recallSend;
        return {
            send: recallSend,
            restore: () => {
                session.send = original;
            }
        };
    }
    createRecallSend(session, baseSend, actionKey, resolved) {
        return async (...args) => {
            const result = await baseSend(...args);
            this.log(resolved, 'send result', actionKey, { hasResult: Boolean(result) });
            this.scheduleRecall(session, actionKey, result, resolved);
            return result;
        };
    }
    scheduleRecall(session, actionKey, sendResult, options) {
        if (!sendResult) {
            this.log(options, 'no message id', actionKey);
            return;
        }
        const channelId = session.channelId;
        if (!channelId) {
            this.log(options, 'missing channel id', actionKey);
            return;
        }
        const ids = Array.isArray(sendResult) ? sendResult : [sendResult];
        for (const id of ids) {
            if (!id)
                continue;
            this.log(options, 'schedule delete', actionKey, { messageId: id, delay: options.delay * 1000 });
            this.ctx.setTimeout(() => {
                var _a;
                (_a = session.bot) === null || _a === void 0 ? void 0 : _a.deleteMessage(channelId, id).then(() => this.log(options, 'delete success', actionKey, { messageId: id })).catch((error) => {
                    this.logInstance.warn(`撤回消息失败: ${error.message}`, { actionKey, messageId: id });
                });
            }, options.delay * 1000);
        }
    }
    resolveOptions(actionKey, local) {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l;
        const actionOverride = actionKey ? (_a = this.config.actions) === null || _a === void 0 ? void 0 : _a[actionKey] : undefined;
        return {
            enabled: (_d = (_c = (_b = local === null || local === void 0 ? void 0 : local.enabled) !== null && _b !== void 0 ? _b : actionOverride === null || actionOverride === void 0 ? void 0 : actionOverride.enabled) !== null && _c !== void 0 ? _c : this.config.enabled) !== null && _d !== void 0 ? _d : true,
            delay: (_g = (_f = (_e = local === null || local === void 0 ? void 0 : local.delay) !== null && _e !== void 0 ? _e : actionOverride === null || actionOverride === void 0 ? void 0 : actionOverride.delay) !== null && _f !== void 0 ? _f : this.config.delay) !== null && _g !== void 0 ? _g : DEFAULT_DELAY,
            autoReply: (_k = (_j = (_h = local === null || local === void 0 ? void 0 : local.autoReply) !== null && _h !== void 0 ? _h : actionOverride === null || actionOverride === void 0 ? void 0 : actionOverride.autoReply) !== null && _j !== void 0 ? _j : this.config.autoReply) !== null && _k !== void 0 ? _k : true,
            logLevel: (_l = this.config.logLevel) !== null && _l !== void 0 ? _l : 'info'
        };
    }
    extractSession(args) {
        const first = args[0];
        if (!first)
            return;
        if (this.looksLikeSession(first))
            return first;
        if (first && typeof first === 'object' && 'session' in first) {
            return first.session;
        }
        return;
    }
    looksLikeSession(payload) {
        return Boolean(payload && typeof payload === 'object' && 'send' in payload && 'bot' in payload);
    }
    log(options, message, actionKey, meta) {
        if (options.logLevel === 'debug') {
            this.logInstance.debug(`[recall] ${message}`, { actionKey, ...meta });
        }
        else if (message === 'delete success' || message === 'schedule delete') {
            this.logInstance.info(`[recall] ${message}`, { actionKey, ...meta });
        }
    }
}
exports.MessageRecallService = MessageRecallService;
function apply(ctx, config) {
    ctx.plugin(MessageRecallService, config);
}
//# sourceMappingURL=index.js.map