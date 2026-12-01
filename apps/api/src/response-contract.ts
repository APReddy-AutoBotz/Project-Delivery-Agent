import {
  InternalServerErrorException,
  type NestInterceptor,
  type ExecutionContext,
  type CallHandler,
} from "@nestjs/common";
import { map } from "rxjs";
import { contracts } from "./contract.js";
import { formatLeadershipStream, wantsLeadershipStream, type LeadershipAnswer } from "./leadership-stream.js";

export class ResponseContractInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context
      .switchToHttp()
      .getRequest<{ method: string; route: { path: string }; headers: { accept?: string }; leadershipOrder?: string[] }>();
    const response = context
      .switchToHttp()
      .getResponse<{ statusCode: number; vary(field: string): void; setHeader(name: string, value: string): void }>();
    const path = request.route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    // Express automatically serves HEAD through GET and strips the wire body.
    const method =
      request.method === "HEAD" ? "get" : request.method.toLowerCase();
    const contract = contracts[`${method} ${path}`];
    return next.handle().pipe(
      map((value: unknown) => {
        if (!contract || response.statusCode !== contract.status)
          throw new InternalServerErrorException();
        if (!contract.response) {
          if (value !== undefined) throw new InternalServerErrorException();
          return undefined;
        }
        const result = contract.response.safeParse(value);
        // Never emit validation issues or the malformed (potentially sensitive) data.
        if (!result.success) throw new InternalServerErrorException();
        if (contract.leadershipStream) {
          response.vary("Accept");
          if (wantsLeadershipStream(request.headers.accept)) {
            const body = formatLeadershipStream(contract.leadershipStream, result.data as LeadershipAnswer, request.leadershipOrder);
            if (Buffer.byteLength(body) > 65_536) throw new InternalServerErrorException();
            response.setHeader("content-type", "text/event-stream; charset=utf-8");
            return body;
          }
        }
        // Nest treats a bare null as an empty 200 response. Preserve the
        // nullable JSON contract for browser clients and retention reads.
        if (result.data === null) {
          response.setHeader("content-type", "application/json; charset=utf-8");
          return "null";
        }
        return result.data;
      }),
    );
  }
}
