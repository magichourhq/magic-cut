import type { StorageAdapter } from "./types";

export class IndexedDBAdapter<T> implements StorageAdapter<T> {
	private dbName: string;
	private storeName: string;
	private version: number;

	constructor({
		dbName,
		storeName,
		version = 1,
	}: {
		dbName: string;
		storeName: string;
		version?: number;
	}) {
		this.dbName = dbName;
		this.storeName = storeName;
		this.version = version;
	}

	private async getDB(): Promise<IDBDatabase> {
		return new Promise((resolve, reject) => {
			const request = indexedDB.open(this.dbName, this.version);

			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				request.result.onversionchange = () => request.result.close();
				resolve(request.result);
			};
			request.onblocked = () =>
				reject(
					new Error(
						"Close other Magic Cut tabs before upgrading project storage.",
					),
				);

			request.onupgradeneeded = (event) => {
				const db = (event.target as IDBOpenDBRequest).result;
				if (!db.objectStoreNames.contains(this.storeName)) {
					db.createObjectStore(this.storeName, { keyPath: "id" });
				}
			};
		});
	}

	private async request<Result>(
		mode: IDBTransactionMode,
		action: (store: IDBObjectStore) => IDBRequest<Result>,
	): Promise<Result> {
		const db = await this.getDB();
		return new Promise((resolve, reject) => {
			try {
				const transaction = db.transaction([this.storeName], mode);
				const request = action(transaction.objectStore(this.storeName));
				transaction.oncomplete = () => {
					db.close();
					resolve(request.result);
				};
				transaction.onabort = () => {
					db.close();
					reject(
						transaction.error ??
							request.error ??
							new Error("Project storage transaction was interrupted."),
					);
				};
				transaction.onerror = () => {
					db.close();
					reject(transaction.error ?? request.error);
				};
			} catch (error) {
				db.close();
				reject(error);
			}
		});
	}

	async get(key: string): Promise<T | null> {
		return (await this.request("readonly", (store) => store.get(key))) ?? null;
	}

	async set({ key, value }: { key: string; value: T }): Promise<void> {
		await this.request("readwrite", (store) =>
			store.put({ ...value, id: key }),
		);
	}

	async remove(key: string): Promise<void> {
		await this.request("readwrite", (store) => store.delete(key));
	}

	async list(): Promise<string[]> {
		return (await this.request("readonly", (store) =>
			store.getAllKeys(),
		)) as string[];
	}

	async getAll(): Promise<T[]> {
		return await this.request("readonly", (store) => store.getAll());
	}

	async clear(): Promise<void> {
		await this.request("readwrite", (store) => store.clear());
	}
}

export async function deleteDatabase({
	dbName,
}: {
	dbName: string;
}): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.deleteDatabase(dbName);
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error);
		request.onblocked = () =>
			reject(new Error("Project storage is in use by another tab."));
	});
}
