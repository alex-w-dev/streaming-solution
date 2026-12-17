import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { WsGateway } from './ws.gateway';
import { TanksController } from './tanks.controller';
import { TanksService } from './tanks.service';
import { GameService } from './game.service';
import { GameController } from './game.controller';
import { StreamingModule } from './streaming/streaming.module';
import { LocalGameGuard } from './game/local-game.guard';
import { VehicleController } from './game/vehicle.controller';
import { VehicleService } from './game/vehicle.service';

@Module({
  imports: [StreamingModule],
  controllers: [AppController, TanksController, GameController, VehicleController],
  providers: [
    AppService,
    WsGateway,
    TanksService,
    GameService,
    LocalGameGuard,
    VehicleService,
  ],
})
export class AppModule {}
