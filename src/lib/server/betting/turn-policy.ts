const configuredSeconds = Number(process.env.CBP_TURN_TIMEOUT_SECONDS ?? 60);

export const TURN_TIMEOUT_SECONDS =
	Number.isSafeInteger(configuredSeconds) && configuredSeconds > 0 && configuredSeconds <= 3600
		? configuredSeconds
		: 60;
