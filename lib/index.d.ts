import { Awaitable, Context, Fragment, Schema, Service, Session } from 'koishi';
declare module 'koishi' {
    interface Context {
        recall: MessageRecallService;
    }
}
export interface RecallOptions {
    enabled?: boolean;
    delay?: number;
    autoReply?: boolean;
}
export interface Config extends RecallOptions {
    logLevel?: 'debug' | 'info';
    actions?: Record<string, RecallOptions>;
}
export declare const Config: Schema<Config>;
export type RecallWrapHandler<T extends any[] = any[]> = (...args: T) => Awaitable<Fragment | void>;
export declare class MessageRecallService extends Service {
    readonly config: Config;
    private logInstance;
    constructor(ctx: Context, config: Config);
    wrap<T extends any[]>(actionKey: string, handler: RecallWrapHandler<T>, options?: RecallOptions): (...args: T) => Promise<void | Fragment>;
    withSession<T>(session: Session, actionKey: string, callback: (send: Session['send']) => Awaitable<T>, options?: RecallOptions): Promise<Awaitable<T>>;
    send(session: Session, actionKey: string, fragment: Fragment, options?: RecallOptions): Promise<string[]>;
    createSender(session: Session, actionKey?: string, options?: RecallOptions): (fragment: Fragment, options?: import("@satorijs/protocol").SendOptions) => Promise<string[]>;
    private patchSession;
    private createRecallSend;
    private scheduleRecall;
    private resolveOptions;
    private extractSession;
    private looksLikeSession;
    private log;
}
export declare function apply(ctx: Context, config: Config): void;
