import { Context } from "@deepseek-ai/cordis";
declare const name = "gemini-team";
declare const inject: string[];
declare function apply(ctx: Context): Promise<void>;
export { apply, inject, name };