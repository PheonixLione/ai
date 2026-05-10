type ActivityDay = { date: string; count: number };

type ActivityHeatmapProps = {
  activityHistory: ActivityDay[];
};

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cellClasses(count: number): string {
  if (count === 0) return "bg-line/50";
  if (count === 1) return "bg-coral/35";
  if (count === 2) return "bg-coral/65";
  return "bg-coral";
}

export function ActivityHeatmap({ activityHistory }: ActivityHeatmapProps) {
  const weeks: ActivityDay[][] = [];
  for (let i = 0; i < activityHistory.length; i += 7) {
    weeks.push(activityHistory.slice(i, i + 7));
  }

  const monthLabels: { col: number; label: string }[] = [];
  weeks.forEach((week, colIdx) => {
    const firstDay = week[0];
    if (!firstDay) return;
    const d = new Date(firstDay.date + "T00:00:00Z");
    if (d.getUTCDate() <= 7) {
      monthLabels.push({ col: colIdx, label: MONTH_ABBR[d.getUTCMonth()] });
    }
  });

  const totalPracticed = activityHistory.filter((d) => d.count > 0).length;
  const isEmpty = totalPracticed === 0;

  return (
    <div className="w-full bg-cream border border-line rounded-[var(--radius-lg)] px-5 py-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-stone">Activity · last 12 weeks</h3>
        {isEmpty ? (
          <span className="font-mono-tabular text-stone text-xs">No sessions yet</span>
        ) : (
          <span className="font-mono-tabular text-coral text-xs font-semibold">
            {totalPracticed} {totalPracticed === 1 ? "day" : "days"}
          </span>
        )}
      </div>

      <div className="overflow-x-auto -mx-1 px-1">
        <div className="flex gap-px min-w-fit">
          {weeks.map((week, colIdx) => {
            const monthLabel = monthLabels.find((m) => m.col === colIdx);
            return (
              <div key={colIdx} className="flex flex-col gap-px">
                <div className="h-3 flex items-end pb-0.5">
                  {monthLabel && (
                    <span className="font-mono text-[9px] text-stone leading-none">{monthLabel.label}</span>
                  )}
                </div>
                {week.map((day, rowIdx) => (
                  <div
                    key={rowIdx}
                    title={`${day.date}: ${day.count} session${day.count !== 1 ? "s" : ""}`}
                    className={`w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-[2px] transition-colors duration-300 ${cellClasses(day.count)}`}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      {isEmpty ? (
        <p className="text-stone text-xs leading-relaxed pt-1 border-t border-line">
          Each square is one day. Cells fill in as you complete practice sessions — start one and your first square will light up here.
        </p>
      ) : (
        <div className="flex items-center justify-end gap-1.5">
          <span className="font-mono text-[9px] text-stone uppercase tracking-wider">Less</span>
          {[0, 1, 2, 3].map((level) => (
            <div key={level} className={`w-2.5 h-2.5 rounded-[2px] ${cellClasses(level)}`} />
          ))}
          <span className="font-mono text-[9px] text-stone uppercase tracking-wider">More</span>
        </div>
      )}
    </div>
  );
}
