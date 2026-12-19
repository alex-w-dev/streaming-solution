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
import { DamageController } from './game/damage.controller';
import { DamageService } from './game/damage.service';
import { VehicleController } from './game/vehicle.controller';
import { VehicleService } from './game/vehicle.service';
import { DecalsController } from './game/decals.controller';
import { DecalsService } from './game/decals.service';

@Module({
  imports: [StreamingModule],
  controllers: [
    AppController,
    TanksController,
    GameController,
    VehicleController,
    DamageController,
    DecalsController,
  ],
  providers: [
    AppService,
    WsGateway,
    TanksService,
    GameService,
    LocalGameGuard,
    VehicleService,
    DamageService,
    DecalsService,
  ],
})
export class AppModule {}
