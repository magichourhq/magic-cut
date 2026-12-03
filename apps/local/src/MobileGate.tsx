import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "./navigation";

export function MobileGate({ children }: { children: ReactNode }) {
	const router = useRouter();
	const [narrow, setNarrow] = useState<boolean | null>(null);
	useEffect(() => {
		setNarrow(
			window.innerWidth < 1024 &&
				localStorage.getItem("magiccut-narrow-window") !== "accepted",
		);
	}, []);
	if (narrow === null) return null;
	if (!narrow) return <>{children}</>;
	return (
		<main className="flex h-screen items-center justify-center bg-background p-8 text-foreground">
			<section className="max-w-md space-y-5">
				<h1 className="text-2xl font-semibold">
					Magic Cut works best on a desktop
				</h1>
				<p className="text-sm leading-relaxed text-muted-foreground">
					Use a wide window, a keyboard, and a browser with local video support.
					Mobile and tablet editing have not been verified.
				</p>
				<div className="flex flex-wrap gap-3">
					<button
						className="magiccut-button magiccut-primary"
						onClick={() => {
							localStorage.setItem("magiccut-narrow-window", "accepted");
							setNarrow(false);
						}}
					>
						Continue in this window
					</button>
					<button
						className="magiccut-button"
						onClick={() => router.push("/projects")}
					>
						Back to projects
					</button>
				</div>
			</section>
		</main>
	);
}
