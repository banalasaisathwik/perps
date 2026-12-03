import 'dotenv/config'
import express, { type NextFunction,type Request,type Response} from 'express'
import cors from 'cors'
import { appRouter } from './routes'
import { connectRedis, listenForEngineResponse } from './redis/engine-client'

await connectRedis()
// we have to catch for safety ,it attches to promises and call we something goes bad
void listenForEngineResponse().catch((error) => {
    console.error("engine response listener stopped", error)
})

const app = express()

const allowedOrigins = (process.env.CORS_ORIGIN ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)

app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : true }))
app.use(express.json())
app.get("/health", (_req, res) => res.json({ ok: true, service: "perps-v1-api" }))
app.use(appRouter)

app.use(ErrorHandler)


function ErrorHandler(err :unknown,_req:Request,res:Response,_next : NextFunction){
    console.log(err)

    res.status(500).send({
        error : (err instanceof Error) ? err.message : "server error"
    })
}

const port = Number(process.env.PORT ?? 3000)
app.listen(port, "0.0.0.0", () => {
    console.log(`backend server started on port ${port}`)
})
