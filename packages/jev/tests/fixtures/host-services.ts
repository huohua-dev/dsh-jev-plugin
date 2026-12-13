/** DSH 0.3 service layering shared by the Host test fixtures. */
import type { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcToolRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import ToolRuntime from '@deepseek-ai/dsh-tools'

/**
 * Mount the Session projection registry. Since DSH 0.2.3-alpha.3 it reads `ctx.sessionData`, so a provider
 * is mounted first unless the test already supplied one. The persisted provider keeps data in memory until
 * a `sessionPersistence` backend is mounted, and stores through it afterwards.
 */
export async function mountSessionProjections(ctx: Context): Promise<void> {
  if (ctx.get('sessionData') === undefined) await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
}

/**
 * Mount `ctx.tools` with a root registry. Since DSH 0.2.3-alpha.2 the runtime has no `mode` option;
 * the native or PTC root registry selects the model-direct surface.
 */
export async function mountTools(ctx: Context, mode: 'native' | 'ptc' = 'native', ptc: Record<string, unknown> = {}): Promise<void> {
  await ctx.plugin(ToolRuntime)
  if (mode === 'ptc') await ctx.plugin(PtcToolRegistry, ptc)
  else await ctx.plugin(NativeToolRegistry)
}
