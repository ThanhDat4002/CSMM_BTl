
export default function HexDecor() {
  return (
    <svg
      className="absolute top-0 right-0 opacity-5 pointer-events-none select-none"
      width="260" height="260" viewBox="0 0 260 260"
    >
      {[...Array(25)].map((_, i) => {
        const col = i % 5, row = Math.floor(i / 5);
        const x = col * 50 + 25 + (row % 2 === 0 ? 0 : 25), y = row * 44 + 25;
        return (
          <polygon
            key={i}
            points={`${x},${y-18} ${x+16},${y-9} ${x+16},${y+9} ${x},${y+18} ${x-16},${y+9} ${x-16},${y-9}`}
            stroke="#06b6d4" fill="none" strokeWidth="0.6"
          />
        );
      })}
    </svg>
  );
}
