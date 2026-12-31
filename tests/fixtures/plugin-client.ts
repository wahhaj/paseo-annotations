/** The plugin host's `usePaseo`: the API object the plugin was started with. */

let current: unknown;

export const providePaseo = (paseo: unknown) => {
  current = paseo;
};

export const usePaseo = () => current;
