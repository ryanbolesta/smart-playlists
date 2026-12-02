import Link from "next/link";
import { PlaylistBuilder } from "../../components/playlist-builder";

export default function BuilderPage() {
  return <main className="metal-background min-h-screen px-6 py-8 font-['Lucida_Grande','Trebuchet_MS',Arial,sans-serif]">
    <div className="mx-auto max-w-2xl">
      <Link href="/" className="text-base font-semibold text-white underline decoration-white/50 underline-offset-4">Smart Playlists</Link>
      <h1 className="mb-6 mt-10 text-4xl font-semibold tracking-tight text-white">Build a discovery playlist</h1>
      <PlaylistBuilder />
    </div>
  </main>;
}
