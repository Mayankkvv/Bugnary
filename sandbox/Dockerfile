FROM bugnary-dev AS build
WORKDIR /build
COPY tracer/CMakeLists.txt ./
COPY tracer/src/ src/
COPY tracer/runtime/ runtime/
RUN cmake -S . -B out -DBUILD_TESTING=OFF -DCMAKE_CXX_COMPILER=clang++ \
    && cmake --build out --target rewrite trace-runtime

FROM bugnary-dev
WORKDIR /opt/bugnary
COPY --from=build /build/out/rewrite /build/out/libtrace-runtime.a ./
COPY --from=build /build/runtime/trace_runtime.hpp ./
USER 65534:65534
WORKDIR /tmp
# Fail-safe lifetime if the host runner unexpectedly exits.
ENTRYPOINT ["/usr/bin/sleep", "45"]
