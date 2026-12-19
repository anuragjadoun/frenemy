import { Home, RotateCcw } from 'lucide-react';
import { useMemo } from 'react';
import { RoomState } from '../types';
import { BrandLogo } from './BrandLogo';

interface ResultsScreenProps {
  room: RoomState;
  selfId: string;
  isHost: boolean;
  onRematch: () => void;
  onBackToHome: () => void;
}

export function ResultsScreen({
  room,
  selfId,
  isHost,
  onRematch,
  onBackToHome,
}: ResultsScreenProps) {
  const rankedPlayers = useMemo(() => {
    return [...room.players].sort(
      (a, b) => b.kills - a.kills || b.hp - a.hp || b.hits - a.hits
    );
  }, [room.players]);

  const mode = room.settings.mode ?? 'ffa';
  const winner = rankedPlayers[0] ?? null;

  const teamStats = useMemo(() => {
    let alpha = room.alphaKills ?? 0;
    let beta = room.betaKills ?? 0;
    if (alpha === 0 && beta === 0) {
      for (const p of room.players) {
        if (p.team === 'alpha') alpha += p.kills;
        if (p.team === 'beta') beta += p.kills;
      }
    }
    return { alpha, beta };
  }, [room.alphaKills, room.betaKills, room.players]);

  const bestAccId = useMemo(() => {
    let bestId: string | null = null;
    let bestVal = -1;
    for (const p of room.players) {
      if (p.shots < 1) continue;
      const acc = p.hits / p.shots;
      if (acc > bestVal) {
        bestVal = acc;
        bestId = p.id;
      }
    }
    return bestVal > 0 ? bestId : null;
  }, [room.players]);

  const topCritsId = useMemo(() => {
    let bestId: string | null = null;
    let bestVal = 0;
    for (const p of room.players) {
      const c = p.crits ?? 0;
      if (c > bestVal) {
        bestVal = c;
        bestId = p.id;
      }
    }
    return bestId;
  }, [room.players]);

  const topRevengeId = useMemo(() => {
    let bestId: string | null = null;
    let bestVal = 0;
    for (const p of room.players) {
      const rv = p.revengeKills ?? 0;
      if (rv > bestVal) {
        bestVal = rv;
        bestId = p.id;
      }
    }
    return bestId;
  }, [room.players]);

  return (
    <div className="safe-top safe-bottom safe-x flex min-h-[100dvh] w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]">
      <header className="mx-auto flex w-full max-w-md min-w-0 items-center justify-between gap-2 border-b border-[#E5E6EA] px-5 py-4">
        <BrandLogo variant="header" className="text-[22px]" />
        <span className="shrink-0 font-mono text-[11px] font-semibold tracking-[0.14em] text-[#5D6068] uppercase tabular-nums">
          Room {room.roomCode}
        </span>
      </header>

      <main className="mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col justify-center gap-8 px-5 py-8">
        {/* Mode-aware Editorial Winner Spotlight */}
        {mode === 'teams' ? (
          <div className="w-full min-w-0 border-b border-[#E5E6EA] pb-7">
            <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Teams Result
            </p>
            <h1
              className={`mt-1.5 break-words text-[2.25rem] font-extrabold leading-[1.06] tracking-[-0.035em] ${
                room.winningTeam === 'beta' ? 'text-[#C81E2B]' : 'text-[#0D0D0F]'
              }`}
            >
              {room.winningTeam === 'alpha'
                ? 'Alpha Wins'
                : room.winningTeam === 'beta'
                  ? 'Beta Wins'
                  : 'Draw'}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-3 font-mono text-[13px] tabular-nums">
              <span className="font-semibold text-[#0D0D0F]">
                Alpha {teamStats.alpha}
              </span>
              <span className="text-[#8B8E96]" aria-hidden="true">
                ·
              </span>
              <span className="font-semibold text-[#C81E2B]">
                Beta {teamStats.beta}
              </span>
            </div>
          </div>
        ) : mode === 'juggernaut' ? (
          <div className="w-full min-w-0 border-b border-[#E5E6EA] pb-7">
            <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Juggernaut Result
            </p>
            <h1
              className={`mt-1.5 break-words text-[2.25rem] font-extrabold leading-[1.06] tracking-[-0.035em] ${
                room.winningTeam === 'boss' ? 'text-[#C81E2B]' : 'text-[#0D0D0F]'
              }`}
            >
              {room.winningTeam === 'boss' ? 'BOSS Wins' : 'Hunters Win'}
            </h1>
            {winner && (
              <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-[#5D6068]">
                <span className="font-semibold text-[#0D0D0F]">
                  Top: {winner.nickname}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {winner.kills} {winner.kills === 1 ? 'elimination' : 'eliminations'}
                </span>
              </div>
            )}
          </div>
        ) : (
          winner && (
            <div className="w-full min-w-0 border-b border-[#E5E6EA] pb-7">
              <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
                Winner
              </p>
              <h1 className="mt-1.5 break-words text-[2.25rem] font-extrabold leading-[1.06] tracking-[-0.035em] text-[#0D0D0F]">
                {winner.nickname}
              </h1>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-[#5D6068]">
                <span className="font-mono font-semibold text-[#0D0D0F] tabular-nums">
                  {winner.kills} {winner.kills === 1 ? 'elimination' : 'eliminations'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{winner.hp} HP left</span>
              </div>
            </div>
          )
        )}

        {/* Editorial Leaderboard Table */}
        <div className="w-full min-w-0 max-w-full">
          <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            <span>Player</span>
            <div className="grid w-36 shrink-0 grid-cols-4 text-right sm:w-44">
              <span>KO</span>
              <span>Hit</span>
              <span>HP</span>
              <span>Acc</span>
            </div>
          </div>

          <div className="divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA]">
            {rankedPlayers.map((player, index) => {
              const accuracy =
                player.shots > 0
                  ? Math.round((player.hits / player.shots) * 100)
                  : 0;
              const isMe = player.id === selfId;
              const tags: string[] = [];
              if (player.id === bestAccId) tags.push('Best Acc');
              if (player.id === topCritsId) tags.push('Crits');
              if (player.id === topRevengeId) tags.push('Revenge');

              return (
                <div
                  key={player.id}
                  className="flex w-full min-w-0 items-center justify-between gap-2 py-3.5 text-[13px]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="w-4 shrink-0 font-mono text-[12px] font-semibold text-[#8B8E96] tabular-nums">
                      {index + 1}
                    </span>
                    <span
                      className="h-3 w-3 shrink-0 rounded-full border border-black/15"
                      style={{ backgroundColor: player.colorHex ?? '#D4D4D8' }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-[#0D0D0F]">
                          {player.nickname}
                          {isMe && (
                            <span className="ml-1 font-normal text-[#5D6068]">
                              (you)
                            </span>
                          )}
                        </span>
                        {mode === 'teams' && player.team && (
                          <span
                            className={`shrink-0 text-[10px] font-bold uppercase ${
                              player.team === 'beta' ? 'text-[#C81E2B]' : 'text-[#0D0D0F]'
                            }`}
                          >
                            {player.team === 'beta' ? 'B' : 'A'}
                          </span>
                        )}
                        {mode === 'juggernaut' && player.isBoss && (
                          <span className="shrink-0 text-[10px] font-bold text-[#C81E2B] uppercase">
                            BOSS
                          </span>
                        )}
                      </div>
                      {tags.length > 0 && (
                        <p className="mt-0.5 text-[10px] font-semibold tracking-[0.06em] text-[#5D6068] uppercase">
                          {tags.join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid w-36 shrink-0 grid-cols-4 text-right font-mono text-[12px] tabular-nums sm:w-44">
                    <span className="font-bold text-[#0D0D0F]">
                      {player.kills}
                    </span>
                    <span className="text-[#5D6068]">{player.hits}</span>
                    <span className="text-[#5D6068]">{player.hp}</span>
                    <span className="text-[#5D6068]">{accuracy}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Actions */}
        <div className="flex w-full min-w-0 flex-col gap-3">
          {isHost ? (
            <button
              type="button"
              onClick={onRematch}
              className="flex h-13 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-5 text-[15px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
            >
              <RotateCcw className="h-4 w-4 shrink-0" strokeWidth={2.1} />
              <span>Rematch</span>
            </button>
          ) : (
            <p className="py-2 text-center text-[13px] font-medium text-[#5D6068]">
              Waiting for host to start a rematch
            </p>
          )}

          <button
            type="button"
            onClick={onBackToHome}
            className="flex h-12 w-full max-w-full items-center justify-center gap-2 rounded-[6px] border border-[#0D0D0F] bg-transparent px-5 text-[14px] font-semibold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white"
          >
            <Home className="h-4 w-4 shrink-0" strokeWidth={1.9} />
            <span>Back to Home</span>
          </button>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-md min-w-0 break-words px-5 pb-5 pt-4 text-center text-[11px] tracking-[0.04em] text-[#8B8E96]">
        Designed and developed by Anurag jadoun
      </footer>
    </div>
  );
}
