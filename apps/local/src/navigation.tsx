import {
	forwardRef,
	useSyncExternalStore,
	type AnchorHTMLAttributes,
} from "react";

const navigationEvent = "magiccut:navigate";

function subscribe(listener: () => void) {
	window.addEventListener("popstate", listener);
	window.addEventListener(navigationEvent, listener);
	return () => {
		window.removeEventListener("popstate", listener);
		window.removeEventListener(navigationEvent, listener);
	};
}

function navigate(href: string, replace: boolean) {
	const destination = new URL(href, window.location.href);
	if (destination.origin !== window.location.origin) {
		throw new Error("Magic Cut navigation stays on this machine.");
	}
	if (replace) {
		window.history.replaceState(null, "", destination);
	} else {
		window.history.pushState(null, "", destination);
	}
	window.dispatchEvent(new Event(navigationEvent));
}

const router = Object.freeze({
	push: (href: string) => navigate(href, false),
	replace: (href: string) => navigate(href, true),
	back: () => window.history.back(),
	forward: () => window.history.forward(),
	refresh: () => window.location.reload(),
	prefetch: async (_href: string) => {},
});

export function useRouter() {
	return router;
}

export function usePathname() {
	return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function useParams<Params = { project_id: string }>() {
	const pathname = usePathname();
	const match = pathname.match(/^\/editor\/([^/]+)\/?$/);
	return (match ? { project_id: decodeURIComponent(match[1]) } : {}) as Params;
}

export function useSearchParams() {
	const search = useSyncExternalStore(subscribe, () => window.location.search);
	return new URLSearchParams(search);
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
	href: string;
	prefetch?: boolean;
	replace?: boolean;
	scroll?: boolean;
};

const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
	{
		href,
		prefetch: _prefetch,
		replace = false,
		scroll: _scroll,
		onClick,
		...props
	},
	ref,
) {
	return (
		<a
			{...props}
			ref={ref}
			href={href}
			onClick={(event) => {
				onClick?.(event);
				if (
					event.defaultPrevented ||
					event.button !== 0 ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.altKey ||
					(props.target && props.target !== "_self") ||
					props.download !== undefined
				) {
					return;
				}
				const destination = new URL(href, window.location.href);
				if (destination.origin !== window.location.origin) return;
				event.preventDefault();
				navigate(href, replace);
			}}
		/>
	);
});

export { Link };
export default Link;
