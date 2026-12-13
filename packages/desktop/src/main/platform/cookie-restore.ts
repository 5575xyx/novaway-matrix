import type { Cookie, Cookies } from "electron"

// Sessions can be shared by several guests. A timed-out native write cannot be
// cancelled: keep its lock until it settles, and never schedule subsequent writes.
const restoring = new WeakSet<object>()

export async function restoreCookies(
  target: Pick<Cookies, "set">,
  cookies: Cookie[],
  current: () => boolean,
  now = () => performance.now(),
) {
  if (restoring.has(target)) return { success: false, error: "上一次登录恢复尚未结束，请稍后重试。" }
  const deadline = now() + 4500
  const epoch = Date.now() / 1000
  const usable = cookies.filter((item) => !Number.isFinite(item?.expirationDate) || item.expirationDate! > epoch)
  if (!usable.length) return { success: false, error: "登录凭据为空或已过期，请重新登录。" }
  if (
    usable.some(
      (item) =>
        !item ||
        typeof item.domain !== "string" ||
        !/^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(item.domain) ||
        typeof item.name !== "string" ||
        typeof item.value !== "string" ||
        (item.expirationDate !== undefined && !Number.isFinite(item.expirationDate)),
    )
  )
    return { success: false, error: "登录凭据格式异常，请重新登录。" }
  restoring.add(target)
  try {
    for (const cookie of usable) {
      if (!current() || now() >= deadline) return { success: false }
      const host = cookie.domain!.replace(/^\./, "")
      await target.set({
        url: `https://${cookie.domain!.startsWith(".") ? "www." : ""}${host}`,
        name: cookie.name,
        value: cookie.value,
        domain: cookie.hostOnly ? undefined : cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        expirationDate: cookie.expirationDate,
      })
    }
    return { success: current() && now() < deadline, setCount: usable.length }
  } catch {
    return { success: false, error: "登录凭据未完整恢复，请重试或重新登录。" }
  } finally {
    restoring.delete(target)
  }
}
