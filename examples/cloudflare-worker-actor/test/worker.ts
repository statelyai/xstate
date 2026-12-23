import { OrderActor as ExampleOrderActor } from '../src/index';

export { default } from '../src/index';

export class OrderActor extends ExampleOrderActor {
  #readingBody = false;

  override fetch(request: Request): Promise<Response> {
    if (request.headers.has('x-test-body-started')) {
      return Promise.resolve(
        new Response(null, { status: this.#readingBody ? 204 : 425 })
      );
    }

    // Signal when the example begins reading the actual streamed request body.
    if (request.headers.has('x-test-slow-body')) {
      const readBody = request.json.bind(request);
      request.json = () => {
        this.#readingBody = true;
        return readBody();
      };
    }

    return super.fetch(request);
  }
}
