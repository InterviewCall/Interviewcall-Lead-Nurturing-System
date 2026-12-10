/** Files imported with ?raw come in as their text. The build and the tests both read them that way. */
declare module '*.hbs?raw' {
    const source: string;
    export default source;
}
