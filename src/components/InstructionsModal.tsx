import { X } from 'lucide-react';
import { useEffect } from 'react';
import { WEAPONS } from '../lib/weapons';

interface InstructionsModalProps {
  onClose: () => void;
}

export function InstructionsModal({ onClose }: InstructionsModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const pistolReload = (WEAPONS.pistol.reloadMs / 1000).toFixed(1);
  const smgReload = (WEAPONS.smg.reloadMs / 1000).toFixed(1);
  const shotgunReload = (WEAPONS.shotgun.reloadMs / 1000).toFixed(1);
  const sniperReload = (WEAPONS.sniper.reloadMs / 1000).toFixed(1);

  return (
    <div
      className="safe-x safe-bottom fixed inset-0 z-50 overflow-y-auto bg-[#FAFAFB] text-[#0D0D0F]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="instructions-title"
    >
      {/* Sticky Editorial Top Bar */}
      <header className="safe-top sticky top-0 z-10 border-b border-[#E5E6EA] bg-[#FAFAFB]">
        <div className="mx-auto flex w-full max-w-md min-w-0 items-center justify-between px-5 py-3.5">
          <h2
            id="instructions-title"
            className="text-[18px] font-semibold tracking-[-0.02em] text-[#0D0D0F]"
          >
            Instructions
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center text-[#5D6068] transition-opacity hover:text-[#0D0D0F] active:opacity-60"
            aria-label="Close instructions"
          >
            <X className="h-5 w-5" strokeWidth={1.8} />
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md min-w-0 px-5 pb-12">
        {/* Section 1: Loadout */}
        <section className="border-b border-[#E5E6EA] py-6">
          <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            1 · Loadout (Choose Your Gun)
          </p>

          <div className="mt-2 divide-y divide-[#E5E6EA]">
            <div className="py-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                  {WEAPONS.pistol.label}
                </h3>
                <span className="font-mono text-[11px] text-[#5D6068] tabular-nums">
                  {WEAPONS.pistol.damage} dmg · {WEAPONS.pistol.magSize} rounds · {pistolReload}s reload
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Balanced gun for normal play. Tap FIRE fast to shoot quickly.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Good for running around and accurate medium-range shots ({WEAPONS.pistol.damage} dmg · {WEAPONS.pistol.magSize} rounds · {pistolReload}s reload).
              </p>
            </div>

            <div className="py-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                  {WEAPONS.smg.label}
                </h3>
                <span className="font-mono text-[11px] text-[#5D6068] tabular-nums">
                  {WEAPONS.smg.damage} dmg · {WEAPONS.smg.magSize} rounds · {smgReload}s reload
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Rapid-fire gun. Hold down the FIRE button to spray bullets non-stop.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Easy to hit a friend who is running across the room, but each bullet does less damage ({WEAPONS.smg.damage} dmg · {WEAPONS.smg.magSize} rounds).
              </p>
            </div>

            <div className="pt-4 pb-1">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                  {WEAPONS.shotgun.label}
                </h3>
                <span className="font-mono text-[11px] text-[#5D6068] tabular-nums">
                  {WEAPONS.shotgun.damage} dmg · {WEAPONS.shotgun.magSize} rounds · {shotgunReload}s reload
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Heavy close-range gun with a bigger aim circle.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Best when a friend is standing close — hits hard ({WEAPONS.shotgun.damage} dmg), but holds fewer rounds ({WEAPONS.shotgun.magSize}) and reloads slower ({shotgunReload}s).
              </p>
            </div>
          </div>
        </section>

        {/* Section 2: Mode */}
        <section className="border-b border-[#E5E6EA] py-6">
          <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            2 · Mode (How You Win)
          </p>

          <div className="mt-2 divide-y divide-[#E5E6EA]">
            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                FFA (Free-for-All)
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Every player fights for themselves. Everyone else is your enemy.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                If 4 friends play, you can shoot all 3 of them. The last player standing (or highest KOs when time ends) wins.
              </p>
            </div>

            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Teams (Alpha vs Beta)
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Players split into two teams:{' '}
                <strong className="font-semibold text-[#0D0D0F]">Alpha</strong> and{' '}
                <strong className="font-semibold text-[#C81E2B]">Beta</strong>. You cannot hurt your own teammate (minimum 2 players per team, so 4+ players total).
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                You and 1 friend are on Alpha; 2 other friends are on Beta. Only shoot the Beta team — shooting your teammate deals 0 damage.
              </p>
            </div>

            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Juggernaut (1 vs All)
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                One player becomes the{' '}
                <strong className="font-semibold text-[#C81E2B]">Boss</strong> with 300 HP and double weapon damage. Everyone else teams up as Hunters to beat the Boss.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                1 Boss fights 3 Hunters at the same time. Hunters win if they knock out the Boss before time runs out; Boss wins by knocking everyone out.
              </p>
            </div>

            <div className="pt-4 pb-1">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                  {WEAPONS.sniper.label}
                </h3>
                <span className="font-mono text-[11px] text-[#5D6068] tabular-nums">
                  {WEAPONS.sniper.damage} dmg · {WEAPONS.sniper.magSize} round · {sniperReload}s reload
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                One-shot elimination mode. Everyone gets a Sniper with {WEAPONS.sniper.magSize} bullet at a time and slower reload ({sniperReload}s).
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Aim carefully (use 2x/3x zoom if far away) — one clean hit ({WEAPONS.sniper.damage} dmg) knocks a friend out immediately!
              </p>
            </div>
          </div>
        </section>

        {/* Section 3: Match Setup */}
        <section className="border-b border-[#E5E6EA] py-6">
          <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            3 · Match Setup
          </p>

          <div className="mt-2 divide-y divide-[#E5E6EA]">
            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Health <span className="font-mono text-[12px] font-normal text-[#5D6068]">(50 / 75 / 100 / 150)</span>
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                How much HP each player starts with. Lower HP = faster matches; higher HP = longer fights.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                At 100 HP with 5 damage per Pistol hit, it takes 20 hits to knock a player out. At 50 HP, it takes 10 hits.
              </p>
            </div>

            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Damage <span className="font-mono text-[12px] font-normal text-[#5D6068]">(5 / 10 / 15 / 20 / 25)</span>
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Standard base hit strength for your room preset. Active weapons (Pistol 5, SMG 3, Shotgun 15, Sniper 100) and Juggernaut Boss 2x / Crit 2x multipliers control live hit damage.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                With 15 damage (or a Shotgun shot), 2 clean hits drop a friend from 100 HP to 70 HP.
              </p>
            </div>

            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Duration <span className="font-mono text-[12px] font-normal text-[#5D6068]">(1m / 3m / 5m / Open)</span>
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                How long the match lasts. <strong className="font-semibold">Open</strong> has no timer.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Pick 3m for a quick 3-minute round. Pick Open to keep playing until only one player/team is left or the Host ends the match.
              </p>
            </div>

            <div className="pt-4 pb-1">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Respawn <span className="font-mono text-[12px] font-normal text-[#5D6068]">(On / Off)</span>
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Controls what happens when your HP reaches 0.
              </p>

              <div className="mt-3 space-y-2.5 border-l border-[#E5E6EA] pl-3.5">
                <div>
                  <p className="text-[13px] font-semibold text-[#0D0D0F]">
                    Off (Elimination)
                  </p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[#5D6068]">
                    Once you are out, you stay out until the match finishes.{' '}
                    <span className="text-[#0D0D0F]">Example:</span> If you lose all HP in the first minute, you watch until the round ends.
                  </p>
                </div>
                <div>
                  <p className="text-[13px] font-semibold text-[#0D0D0F]">
                    On (5s delay)
                  </p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[#5D6068]">
                    After a 5-second pause, you come back into the game with full HP and keep playing until time runs out.{' '}
                    <span className="text-[#0D0D0F]">Example:</span> In a 3m match, players keep returning and the one with the most KOs wins.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 4: Matching */}
        <section className="border-b border-[#E5E6EA] py-6">
          <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            4 · Matching (Shirt Color Check)
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-[#5D6068]">
            When you fire, the camera checks your friend&apos;s scanned shirt color inside their body box so empty walls don&apos;t count as hits.
          </p>

          <div className="mt-2 divide-y divide-[#E5E6EA]">
            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Strict
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Needs a very close shirt color match before counting a hit.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Best outdoors in bright daylight when everyone wears clearly different colors. In a dark room, a red shirt can look dark brown and might miss.
              </p>
            </div>

            <div className="py-4">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Normal{' '}
                <span className="text-[11px] font-semibold text-[#C81E2B] uppercase">
                  Recommended
                </span>
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                Balanced check that works well in most rooms and outdoor spots.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                A blue shirt still counts cleanly under indoor bulbs or light shadows, while blank walls still won&apos;t count.
              </p>
            </div>

            <div className="pt-4 pb-1">
              <h3 className="text-[14px] font-semibold text-[#0D0D0F]">
                Forgiving
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#0D0D0F]">
                More relaxed color matching for dim rooms or mixed lighting and shadows.
              </p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[#5D6068]">
                <strong className="font-semibold text-[#0D0D0F]">Example:</strong>{' '}
                Helps hits register in low light, but if two friends wear similar colors (like Blue and Teal), shots might mix up — wear clearly different colors!
              </p>
            </div>
          </div>
        </section>

        {/* Section 5: Quick Tips */}
        <section className="py-6">
          <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            5 · Quick Tips
          </p>

          <div className="mt-2 divide-y divide-[#E5E6EA]">
            <p className="py-3.5 text-[13px] leading-relaxed text-[#0D0D0F]">
              <strong>Scan your shirt in the same lighting</strong> where you will play, and ask everyone to wear{' '}
              <strong>different shirt colors</strong> (avoid two people wearing dark blue/black).
            </p>
            <p className="py-3.5 text-[13px] leading-relaxed text-[#0D0D0F]">
              Use <strong>Test Shot</strong> in the Lobby before starting — aim at a friend to confirm their name shows up, and aim at a wall to confirm it says no target.
            </p>
            <p className="py-3.5 text-[13px] leading-relaxed text-[#0D0D0F]">
              Aim cleanly at your friend&apos;s <strong>chest/shirt</strong> (or slightly above for 2x Crit headshots where enabled) and keep all players on the same screen/Wi-Fi.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
