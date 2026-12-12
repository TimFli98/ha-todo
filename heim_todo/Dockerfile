ARG BUILD_FROM
FROM $BUILD_FROM

# Nur Python aus der Standardbibliothek, keine weiteren Pakete nötig
RUN apk add --no-cache python3 tzdata

COPY app /app
COPY integration /integration
COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
