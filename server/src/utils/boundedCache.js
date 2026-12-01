/**
 * Estruturas Map/Set com teto máximo de capacidade e evicção FIFO/LRU por reinserção.
 * Impede crescimento ilimitado de memória em workers Node.js de longa duração.
 */
export class BoundedMap extends Map {
    constructor(maxSize = 2000, entries = undefined) {
        super(entries);
        this.maxSize = Math.max(1, Number(maxSize) || 2000);
        this.#trim();
    }

    #trim() {
        while (this.size > this.maxSize) {
            const oldestKey = this.keys().next().value;
            if (oldestKey === undefined && !this.has(undefined)) break;
            this.delete(oldestKey);
        }
    }

    set(key, value) {
        if (this.has(key)) {
            this.delete(key);
        }
        super.set(key, value);
        this.#trim();
        return this;
    }
}

export class BoundedSet extends Set {
    constructor(maxSize = 2000, values = undefined) {
        super(values);
        this.maxSize = Math.max(1, Number(maxSize) || 2000);
        this.#trim();
    }

    #trim() {
        while (this.size > this.maxSize) {
            const oldestValue = this.values().next().value;
            this.delete(oldestValue);
        }
    }

    add(value) {
        if (this.has(value)) {
            this.delete(value);
        }
        super.add(value);
        this.#trim();
        return this;
    }
}
