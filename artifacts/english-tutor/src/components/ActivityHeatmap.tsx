type ActivityDay = { date: string; count: number };

type ActivityHeatmapProps = {
  activityHistory: ActivityDay[];
};

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_LABELS = ["M", "W", "F"];
const DAY_LABEL_ROWS = [0, 2, 4];

function cellColor(count: number): string {
  if (count === 0) return "bg-white/5 border-white/10";
  if (count === 1) return "bg-emerald-700/70 border-emerald-600/50";
  if (count === 2) return "bg-emerald-500/80 border-emerald-400/60";
  return "bg-emerald-400 border-emerald-300/70 shadow-sm shadow-emerald-500/30";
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

  return (
    <div className="w-full bg-white/5 border border-white/10 rounded-2xl px-5 py-4 space-y-3 backdrop-blur-sm">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-white/70 uppercase tracking-wider">Activity — Last 12 Weeks</h3>
        <span className="text-xs text-indigo-300/70 font-medium">
          {totalPracticed} {totalPracticed === 1 ? "day" : "days"} practiced
        </span>
      </div>

      <div className="flex gap-1.5">
        <div className="flex flex-col justify-between pt-5 pb-0.5 gap-0 mr-0.5">
          {DAY_LABELS.map((label, idx) => (
            <span
              key={label}
              className="text-[9px] text-white/25 font-medium leading-none"
              style={{ gridRow: DAY_LABEL_ROWS[idx] + 1 }}
            >
              {label}
            </span>
          ))}
        </div>

        <div className="flex-1 overflow-hidden">
          <div className="flex gap-px">
            {weeks.map((week, colIdx) => {
              const monthLabel = monthLabels.find((m) => m.col === colIdx);
              return (
                <div key={colIdx} className="flex flex-col gap-px flex-1">
                  <div className="h-4 flex items-end pb-0.5">
                    {monthLabel && (
                      <span className="text-[9px] text-white/35 font-medium leading-none">{monthLabel.label}</span>
                    )}
                  </div>
                  {week.map((day, rowIdx) => (
                    <div
                      key={rowIdx}
                      title={`${day.date}: ${day.count} session${day.count !== 1 ? "s" : ""}`}
                      className={`aspect-square rounded-sm border transition-all duration-300 ${cellColor(day.count)}`}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5">
        <span className="text-[9px] text-white/30">Less</span>
        {[0, 1, 2, 3].map((level) => (
          <div
            key={level}
            className={`w-2.5 h-2.5 rounded-sm border ${cellColor(level)}`}
          />
        ))}
        <span className="text-[9px] text-white/30">More</span>
      </div>
    </div>
  );
}
