export type CalculatorErrorCode =
  | "SYNTAX_ERROR"
  | "DIVISION_BY_ZERO"
  | "DOMAIN_ERROR"
  | "OVERFLOW_ERROR"
  | "VALIDATION_ERROR"
  | "UNIT_CONVERSION_ERROR"
  | "SECURITY_LIMIT_ERROR";

export class CalculatorError extends Error {
  public readonly code: CalculatorErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: CalculatorErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "CalculatorError";
    this.code = code;
    this.details = details;
  }
}

export class ExpressionSyntaxError extends CalculatorError {
  constructor(message: string, position?: number) {
    super(
      "SYNTAX_ERROR",
      position !== undefined ? `${message} (konum: ${position})` : message,
      position !== undefined ? { position } : undefined
    );
    this.name = "ExpressionSyntaxError";
  }
}

export class DivisionByZeroError extends CalculatorError {
  constructor(message = "Sıfıra bölme hatası.") {
    super("DIVISION_BY_ZERO", message);
    this.name = "DivisionByZeroError";
  }
}

export class DomainError extends CalculatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("DOMAIN_ERROR", message, details);
    this.name = "DomainError";
  }
}

export class OverflowError extends CalculatorError {
  constructor(message = "Sayısal taşma (overflow): sonuç sonlu gerçek sayı sınırlarını aştı.") {
    super("OVERFLOW_ERROR", message);
    this.name = "OverflowError";
  }
}

export class ValidationError extends CalculatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}

export class UnitConversionError extends CalculatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("UNIT_CONVERSION_ERROR", message, details);
    this.name = "UnitConversionError";
  }
}

export class SecurityLimitError extends CalculatorError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("SECURITY_LIMIT_ERROR", message, details);
    this.name = "SecurityLimitError";
  }
}

export function assertFiniteNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new ValidationError(`'${name}' parametresi geçerli bir sayı olmalıdır.`, {
      parameter: name,
      received: value,
    });
  }
  if (!Number.isFinite(value)) {
    throw new OverflowError(`'${name}' parametresi sonlu bir sayı olmalıdır.`);
  }
  return value;
}

export function assertFiniteResult(value: number, context?: string): number {
  if (Number.isNaN(value)) {
    throw new DomainError(
      context
        ? `Geçersiz sayısal sonuç (NaN): ${context}`
        : "Hesaplama tanımsız sonuç (NaN) üretti."
    );
  }
  if (!Number.isFinite(value)) {
    throw new OverflowError(
      context
        ? `Sayısal taşma (overflow): ${context}`
        : "Sayısal taşma (overflow): sonuç sonlu gerçek sayı sınırlarını aştı."
    );
  }
  return Object.is(value, -0) ? 0 : value;
}
