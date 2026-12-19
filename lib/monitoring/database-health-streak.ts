import { isStagingDeployment } from "@/lib/deployment/environment";
import { Redis } from "@upstash/redis";

// Keep one outcome per five-minute slot across concurrent cron retries and server instances.
const updateStreak = `
local slot = tonumber(ARGV[1])
local previous = tonumber(redis.call('HGET', KEYS[1], 'slot')) or -1
local start = tonumber(redis.call('HGET', KEYS[1], 'start')) or -1
if slot < previous then return -1 end
if slot > previous then
  if ARGV[2] == '0' then
    start = -1
  elseif previous ~= slot - 1 or start < 0 then
    start = slot
  end
  redis.call('HSET', KEYS[1], 'slot', slot, 'start', start)
  redis.call('EXPIRE', KEYS[1], 86400)
end
if start >= 0 and slot - start >= 2 then return start end
return -1
`;

export async function recordCollectionCheck(now: Date, incomplete: boolean): Promise<number | null> {
  if (isStagingDeployment()) return null;
  try {
    const slot = Math.floor(now.getTime() / 300_000);
    const start = await Redis.fromEnv().eval<number[], number>(updateStreak,
      ["itrader:monitoring:production:database-collection"], [slot, Number(incomplete)]);
    return start >= 0 ? start : null;
  } catch {
    console.error("Database metrics streak could not be recorded");
    return null;
  }
}
